# TARGET

목표 숫자를 넘지 않으면서 가장 가까운 합을 노리는 2~6인 실시간 카드 배팅 게임이다. 브라우저에서 PC와 모바일 모두 플레이할 수 있다.

- 규칙과 기획: [docs/DESIGN.md](docs/DESIGN.md)
- 작업 목록과 협업 방식: [docs/TASKS.md](docs/TASKS.md), [docs/WORKFLOW.md](docs/WORKFLOW.md)
- 구현 중 생긴 질문: [docs/QUESTIONS.md](docs/QUESTIONS.md)

> 칩은 게임 안에서만 쓰는 점수다. 현금 가치가 없다.

## 실행

Node.js 20 이상이 필요하다.

```bash
npm install
npm start
```

브라우저에서 http://localhost:3000 을 연다. 포트는 `PORT` 환경 변수로 바꿀 수 있다.

같은 컴퓨터에서 혼자 시험하려면 브라우저 창을 두 개 열고(하나는 시크릿 창), 한쪽에서 방을 만들고 다른 쪽에서 방 코드로 참가한다. 같은 브라우저의 일반 탭 두 개는 저장된 자리 정보를 공유하므로 시크릿 창을 쓴다.

개발 중에는 파일이 바뀔 때마다 서버를 다시 띄우는 `npm run dev`를 쓸 수 있다.

## 테스트

```bash
npm test
```

| 파일 | 내용 |
|---|---|
| `test/engine.test.js` | 규칙 엔진: 덱, 앤티, 배팅 검증, 사이드팟, 무승부 이월, P1~P6, 무작위 300판 칩 보존 |
| `test/server.test.js` | 서버: 방 생성과 참가, 한 판 완주, 중복 입력, 재접속, 방장 이양, P7, 비공개 정보 누출 |
| `test/exceptions.test.js` | 예외: 다른 창 접속, 유예 시간, 자리 비움 후 복귀, 게임 중 퇴장, 잘못된 입력, 방 정리 |

## 구조

```
src/engine/    규칙 엔진 (서버, 화면과 무관한 순수 코드)
  constants.js   숫자 상수, 앤티 계산
  deck.js        덱 구성과 셔플
  pots.js        사이드팟 계산과 팟 승자 판정
  game.js        라운드 진행, 배팅, HIT/STAY, 판정, 탈락, 사용자별 화면 데이터
src/server/    Socket.IO 서버
  room.js        방, 대기실, 연결 끊김과 재접속, 자동 행동(P6), 강제 종료(P7)
  app.js         HTTP와 소켓 이벤트 연결
  index.js       실행 진입점
public/        브라우저 화면 (빌드 없이 그대로 제공)
test/          node:test 테스트
```

서버가 셔플, 판정, 칩 계산을 모두 맡는다. 클라이언트에는 사용자별로 걸러낸 상태만 보낸다. 공개 전 상대의 카드 값, 합계, 덱 순서는 보내지 않는다.

## 소켓 이벤트

| 보내는 쪽 | 이벤트 | 내용 |
|---|---|---|
| 클라이언트 | `room:create` `{name}` | 방 만들기. 응답으로 `{code, token, id}` |
| 클라이언트 | `room:join` `{code, name}` | 방 참가 |
| 클라이언트 | `room:resume` `{code, token}` | 재접속 |
| 클라이언트 | `room:ready` `{ready}` / `room:start` / `room:lobby` / `room:leave` | 대기실 조작 |
| 클라이언트 | `game:act` `{type, amount?, seq}` | 행동. `seq`는 마지막으로 받은 상태의 값 (중복 입력 방지) |
| 서버 | `state` | 사용자별 방과 게임 상태 |
| 서버 | `replaced` | 같은 자리로 다른 창이 접속함 |

## 배포

배포 환경과 실제 배포는 오너가 결정한다. 서버는 한 프로세스 안의 메모리에 방을 보관하므로, 서버를 다시 시작하면 진행 중인 방이 사라진다. 여러 서버로 늘리려면 방 상태 저장소와 Socket.IO 어댑터가 따로 필요하다. 비밀값은 사용하지 않으며, 생기면 `.env`로 관리하고 저장소에 올리지 않는다.
