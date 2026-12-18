# 작업 목록

상태: `todo` → `doing` → `review` → `changes` → `done`
작성자는 번갈아 맡는다 (홀수 번호: Claude Code, 짝수 번호: Codex). 검토자는 작성자의 상대 에이전트다.

| # | 작업 | 작성 | 검토 | 상태 | 완료 조건 |
|---|---|---|---|---|---|
| 1 | 게임 기획서 작성 (`docs/DESIGN.md`) | Codex, Claude Code(칩 배팅) | 오너 | review | 장르, 핵심 루프, 조작, 목표 범위가 정해짐 |
| 2 | 규칙 엔진 + 단위 테스트 (`src/engine/`) | Claude Code | 오너 (Codex 가능 시 Codex) | review | DESIGN.md 확인 기준의 규칙 테스트 통과 |
| 3 | Socket.IO 서버: 방, 대기실, 턴, 사용자별 데이터 필터링 | Claude Code | 오너 (Codex 가능 시 Codex) | review | 클라이언트 2개 이상으로 한 판 완주 (통합 테스트) |
| 4 | 화면: 테이블, 카드, 배팅 조작부, 6인 배치, 모바일 | Claude Code | 오너 (Codex 가능 시 Codex) | review | 2~6인에서 조작부가 겹치지 않음 |
| 5 | 예외 처리: 재접속, 방장 퇴장, 중복 입력, P1~P7 | Claude Code | 오너 (Codex 가능 시 Codex) | review | 예외 테스트 통과 |
| 6 | 연출: 주사위, 셔플, 지급, 칩 이동, 뒤집기, 승리 효과 | Claude Code | 오너 (Codex 가능 시 Codex) | review | 연출이 서버 진행을 막지 않음 |

> 2026-12-18 오너 지시: Task #1 검토는 오너가 한다(B안). Task #2~#6은 Claude Code가 연속으로 작성한다. 오너의 기획서 승인 전에 진행하므로, 기획서가 바뀌면 코드도 따라 고친다. 브랜치는 task/1-design 위에 차례로 쌓았다(task/1-design → task/2-engine → task/3-server → task/4-ui → task/5-exceptions → task/6-effects). task/6-effects 하나만 main에 병합하면 전부 들어간다.
