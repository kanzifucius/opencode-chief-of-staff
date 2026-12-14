# One ticket per fresh agent

Read repository AGENTS.md and the assigned ticket. Confirm prerequisites and inspect existing behaviour. Record the problem and approach in the ticket. Mark it in progress. Work only on this ticket; preserve user changes and compatibility. For bugs demonstrate the failure first. Add meaningful tests, update affected docs in British English and regenerate derived files. Do not commit or push.

Run `npm run render`, then `npm test`, `npm run typecheck`, and `node scripts/render.mjs --check`. Build docs strictly when affected. Review the diff. Record results, blockers and follow-ups in the ticket. Mark complete and tick PROGRESS.md only when acceptance criteria and checks pass. Return a concise handoff with files changed and suggested conventional commit subject. Leave scheduling to the parent.
