import express from 'express';

// 5 万码点在 JSON 转义后可超过 256 KiB，留出正文与元数据的空间。
export const jsonBodyParser = express.json({ limit: '512kb' });
