const winston = require('winston');
require('winston-daily-rotate-file');
const path = require('path');

// 定义日志目录
const logDir = path.join(__dirname, '../logs');

// 定义日志格式
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.printf(({ timestamp, level, message }) => {
    return `${timestamp} [${level.toUpperCase()}]: ${message}`;
  })
);

// 创建 Logger 实例
const logger = winston.createLogger({
  format: logFormat,
  transports: [
    // 1. 错误日志：只记录 error 级别
    new winston.transports.DailyRotateFile({
      filename: path.join(logDir, 'error-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      level: 'error',
      maxSize: '20m',
      maxFiles: '14d', // 保留14天
    }),
    // 2. 综合日志：记录所有级别
    new winston.transports.DailyRotateFile({
      filename: path.join(logDir, 'combined-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      maxSize: '20m',
      maxFiles: '14d',
    }),
  ],
});

// 如果不是生产环境，也输出到控制台
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.Console({
    format: winston.format.combine(
      winston.format.colorize(),
      winston.format.simple()
    ),
  }));
}

// 创建一个流对象，供 morgan 使用
logger.stream = {
  write: (message) => {
    logger.info(message.trim());
  },
};

module.exports = logger;
