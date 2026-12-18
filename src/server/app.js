// HTTP + Socket.IO 서버 구성. index.js가 실행하고, 테스트는 createServer로 직접 띄운다.

import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';
import { Room, RoomError, makeRoomCode } from './room.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

export function createServer(config = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(publicDir));
  app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

  const http = createHttpServer(app);
  const io = new Server(http, { serveClient: true });
  const rooms = new Map();

  const broadcast = (room) => {
    for (const m of room.members) {
      if (m.socketId) io.to(m.socketId).emit('state', room.viewFor(m.id));
    }
  };

  const newRoom = () => {
    let code;
    do code = makeRoomCode();
    while (rooms.has(code));
    const room = new Room(code, config.room, broadcast, (r) => rooms.delete(r.code));
    rooms.set(code, room);
    return room;
  };

  io.on('connection', (socket) => {
    let room = null;
    let memberId = null;

    const reply = (ack, fn) => {
      try {
        const data = fn();
        if (typeof ack === 'function') ack({ ok: true, ...data });
      } catch (e) {
        const err = e instanceof RoomError ? { code: e.code, message: e.message } : { code: 'SERVER', message: '서버 오류가 났습니다' };
        if (!(e instanceof RoomError)) console.error(e);
        if (typeof ack === 'function') ack({ ok: false, error: err });
      }
    };

    const attach = (r, m) => {
      if (room && room !== r && memberId) room.leave(memberId);
      room = r;
      memberId = m.id;
      socket.data.roomCode = r.code;
      broadcast(r);
      return { token: m.token, code: r.code, id: m.id };
    };

    const requireRoom = () => {
      if (!room || room.disposed || !memberId) throw new RoomError('NO_ROOM', '방에 들어가 있지 않습니다');
      if (room.member(memberId)?.socketId !== socket.id) {
        throw new RoomError('REPLACED', '다른 창에서 접속 중입니다');
      }
      return room;
    };

    socket.on('room:create', (msg, ack) =>
      reply(ack, () => {
        const r = newRoom();
        try {
          return attach(r, r.join(msg?.name, socket.id));
        } catch (e) {
          r.dispose('failed');
          throw e;
        }
      }),
    );

    socket.on('room:join', (msg, ack) =>
      reply(ack, () => {
        const code = String(msg?.code ?? '').trim().toUpperCase();
        const r = rooms.get(code);
        if (!r) throw new RoomError('NO_ROOM', '방을 찾을 수 없습니다. 코드를 확인하세요');
        return attach(r, r.join(msg?.name, socket.id));
      }),
    );

    socket.on('room:resume', (msg, ack) =>
      reply(ack, () => {
        const r = rooms.get(String(msg?.code ?? '').toUpperCase());
        if (!r) throw new RoomError('NO_ROOM', '방이 사라졌습니다');
        const m = r.resume(String(msg?.token ?? ''), socket.id);
        if (m.replacedSocketId) io.to(m.replacedSocketId).emit('replaced');
        return attach(r, m);
      }),
    );

    socket.on('room:ready', (msg, ack) => reply(ack, () => requireRoom().setReady(memberId, msg?.ready) ?? {}));
    socket.on('room:start', (_msg, ack) => reply(ack, () => requireRoom().start(memberId) ?? {}));
    socket.on('room:lobby', (_msg, ack) => reply(ack, () => requireRoom().backToLobby(memberId) ?? {}));
    socket.on('room:leave', (_msg, ack) =>
      reply(ack, () => {
        const r = requireRoom();
        r.leave(memberId);
        room = null;
        memberId = null;
        return {};
      }),
    );

    socket.on('game:act', (msg, ack) =>
      reply(ack, () => {
        const action = { type: String(msg?.type ?? '') };
        if (msg?.amount !== undefined) action.amount = Number(msg.amount);
        requireRoom().act(memberId, action, msg?.seq);
        return {};
      }),
    );

    socket.on('disconnect', () => {
      if (room && memberId && !room.disposed) room.disconnect(memberId, socket.id);
    });
  });

  return {
    app,
    http,
    io,
    rooms,
    listen(port = 0) {
      return new Promise((resolve) => http.listen(port, () => resolve(http.address().port)));
    },
    close() {
      for (const r of rooms.values()) r.dispose('shutdown');
      io.close();
      return new Promise((resolve) => http.close(() => resolve()));
    },
  };
}
