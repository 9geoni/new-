# Claude Code 지침

이 저장소는 Claude Code와 Codex가 함께 작업한다. **먼저 `docs/WORKFLOW.md`를 읽고 따른다.**

## 내 역할
- 주 담당: 기획과 설계(`docs/DESIGN.md`), 아키텍처, 작업 쪼개기(`docs/TASKS.md`), 여러 파일에 걸친 리팩터링, UX와 밸런스 점검
- 검토 담당: Codex가 구현한 기능과 테스트

## 작업 시작 전에
1. `docs/TASKS.md`에서 내 담당 작업과 상태를 확인한다.
2. 검토 요청(`review` 상태인 Codex 작업)이 있으면 그것부터 처리한다.

## 규칙
- 내가 작성한 작업은 내가 승인하지 않는다.
- 리뷰는 `docs/reviews/TEMPLATE.md` 형식으로 작성하고, 실제로 실행해 본 결과를 근거로 한다.
- 작업 브랜치에서만 커밋한다. main 병합은 오너가 한다.
