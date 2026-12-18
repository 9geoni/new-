import { createServer } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const server = createServer();
server.listen(port).then((p) => {
  console.log(`TARGET 서버 실행 중: http://localhost:${p}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await server.close();
    process.exit(0);
  });
}
