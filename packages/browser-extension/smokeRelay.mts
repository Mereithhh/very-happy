// Loopback-only fixture. Reuse the production router with two synthetic device identities.
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { rpcHandler } from '../happy-server/sources/app/api/socket/rpcHandler';

if (!process.send) throw Error('Run through smoke.mts');
const http = createServer();
const io = new Server(http, { path: '/v1/updates' });
io.on('connection', socket => {
    const scope = socket.handshake.auth.scope;
    rpcHandler('fixture', socket, io, scope === 'desktop' || scope === 'chat' ? scope : undefined);
});
http.listen(0, '127.0.0.1', () => process.send!((http.address() as { port: number }).port));
process.on('disconnect', () => io.close());
