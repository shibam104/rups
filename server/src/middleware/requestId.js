import crypto from 'node:crypto';

export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  const id =
    incoming && incoming.trim().length > 0 && incoming.length <= 128
      ? incoming.trim()
      : `req_${crypto.randomUUID()}`;
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
