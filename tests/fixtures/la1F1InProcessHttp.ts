import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';

export function inProcessRequest(app: (req: IncomingMessage, res: ServerResponse) => void, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{status:number; ok:boolean; data:any}> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = new Duplex({
      read() { /* The synthetic client only writes through IncomingMessage. */ },
      write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
    });
    Object.assign(socket, { remoteAddress: '127.0.0.1' });
    const req = new IncomingMessage(socket as unknown as Socket);
    req.method = method;
    req.url = path;
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;
    req.complete = true;
    headers = Object.fromEntries(Object.entries(headers).map(([key,value])=>[key.toLowerCase(),value]));
    req.headers = { host: '127.0.0.1:39124', ...headers, ...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }) };
    const res = new ServerResponse(req);
    res.assignSocket(socket as unknown as Socket);
    const deadline = setTimeout(() => reject(new Error('in-process Express request timed out: ' + path)), 30000);
    res.once('finish', () => {
      clearTimeout(deadline);
      const wire = Buffer.concat(chunks).toString('utf8');
      try { resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, data: JSON.parse(wire.slice(wire.indexOf('\r\n\r\n') + 4)) }); }
      catch (e) { reject(new Error(path + ' ' + wire.slice(0, 400), { cause:e })); }
    });
    app(req, res);
    if (body !== undefined) req.push(Buffer.from(body));
    req.push(null);
  });
}
