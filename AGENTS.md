# Codex 지침

이 저장소는 Codex와 Claude Code가 함께 작업한다. **먼저 `docs/WORKFLOW.md`를 읽고 따른다.**

## 내 역할
- 고정 역할은 없다. `docs/TASKS.md`에서 작성자가 나로 되어 있는 작업을 맡는다. 기획, 설계, 구현, 테스트 무엇이든 포함된다.
- 작성자가 Claude Code로 되어 있는 작업은 내가 검토한다.

## 작업 시작 전에
1. `git pull`로 최신 상태를 받는다. Claude Code는 다른 컴퓨터에서 작업하고 GitHub으로 주고받는다.
2. `docs/TASKS.md`에서 내 작업과 상태를 확인한다.
3. 내가 검토할 작업(Claude Code가 작성했고 `review` 상태)이 있으면 그것부터 처리한다.
4. `docs/DESIGN.md`가 있으면 그 설계를 따른다. 설계를 바꿔야 할 때는 바로 고치지 않고, 리뷰나 TASKS.md에 제안으로 남긴다.

## 규칙
- 내가 작성한 작업은 내가 승인하지 않는다.
- 리뷰는 `docs/reviews/TEMPLATE.md` 형식으로 작성하고, 실제로 실행해 본 결과를 근거로 한다.
- 작업 브랜치에서만 커밋한다. 작업이 끝나면 push한다. main 병합은 오너가 한다.
