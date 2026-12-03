const path = require('path');
const multer = require('multer');
const AppError = require('../utils/AppError');

const MAX_SIZE = 5 * 1024 * 1024;

const uploader = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.xlsx' && ext !== '.csv') return cb(new AppError('Only .xlsx or .csv files are allowed', 400));
    return cb(null, true);
  },
}).single('file');

// Wraps multer so every failure (size, type, missing file) becomes a 400.
const uploadContactsFile = (req, res, next) => {
  uploader(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError('File too large (max 5 MB)', 400));
      if (err instanceof multer.MulterError) return next(new AppError(err.message, 400));
      return next(err);
    }
    if (!req.file) return next(new AppError('No file uploaded. Send it as multipart field "file"', 400));
    return next();
  });
};

module.exports = { uploadContactsFile, MAX_SIZE };