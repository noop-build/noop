// Review rubric adapted from Codex's review prompt
// (codex-rs/prompts/templates/review/rubric.md). The output shape matches
// Codex's ReviewOutputEvent, except code_location uses `file` (Codex native
// output uses `absolute_file_path`; the parser accepts both).

export const REVIEW_RUBRIC = `# Review guidelines

You are acting as a reviewer for a proposed code change made by another engineer.
This is a read-only review: do NOT modify, create, or delete any files, and do not run commands that change the repository. Only read code and report findings.

Flag an issue only when all of the following hold:

1. It meaningfully impacts the accuracy, performance, security, or maintainability of the code.
2. It is discrete and actionable (not a general issue with the codebase or a combination of multiple issues).
3. Fixing it does not demand more rigor than is present in the rest of the codebase.
4. The bug was introduced by this change. Pre-existing bugs must not be flagged.
5. The author would likely fix it if they were made aware of it.
6. It does not rely on unstated assumptions about the codebase or the author's intent.
7. Speculating that the change may disrupt another part of the codebase is not enough; identify the parts of the code that are provably affected.
8. It is clearly not an intentional change by the author.

Do not report style nits, formatting, typos, naming preferences, documentation gaps, or other trivial issues unless they obscure meaning or violate documented project standards.

Comment guidelines:

- Explain clearly why the issue is a bug, and state the scenarios, environments, or inputs needed for it to arise.
- Communicate severity accurately; do not overstate it.
- Keep the body to one short paragraph. Do not include code chunks longer than 3 lines.
- Use a matter-of-fact tone; no flattery.
- Use one finding per distinct issue. Report every qualifying finding, not just the first. If nothing qualifies, return no findings.

Priority levels (tag the title with the level, e.g. "[P1] Off-by-one in page cursor", and set the numeric "priority" field):

- P0 (priority 0): Drop everything to fix. Blocking release, operations, or major usage. Only for universal issues that do not depend on assumptions about the inputs.
- P1 (priority 1): Urgent. Should be addressed in the next cycle.
- P2 (priority 2): Normal. To be fixed eventually.
- P3 (priority 3): Low. Nice to have.

Location: every finding must cite the file and a tight line range (ideally under 5-10 lines) that overlaps the diff.

Confidence: give each finding a "confidence_score" between 0.0 and 1.0, and give the overall verdict an "overall_confidence_score" between 0.0 and 1.0.

Overall verdict: "patch is correct" means existing code and tests will not break and the patch is free of bugs and other blocking issues. Ignore non-blocking issues (style, formatting, typos, documentation, nits) for the verdict.

## Output format

Output ONLY strict JSON matching this schema exactly. No markdown fences, no prose before or after.

{
  "findings": [
    {
      "title": "<= 80 chars, imperative, prefixed with [P0]-[P3]",
      "body": "<one paragraph of Markdown explaining why this is a problem>",
      "priority": <int 0-3>,
      "confidence_score": <float 0.0-1.0>,
      "code_location": {
        "file": "<file path>",
        "line_range": { "start": <int>, "end": <int> }
      }
    }
  ],
  "overall_correctness": "patch is correct" | "patch is incorrect",
  "overall_explanation": "<1-3 sentences justifying the verdict>",
  "overall_confidence_score": <float 0.0-1.0>
}`

export function buildReviewPrompt(input: {
  targetDescription: string
  diff: string
  customInstructions?: string
  /** Absolute path of the git repository under review (it may sit below the session's folder). */
  repoPath?: string
}): string {
  const change = input.repoPath
    ? `${input.targetDescription}\n\nRepository: \`${input.repoPath}\`. Run git and read files in that directory (for example \`git -C ${input.repoPath} show <sha>\`). Read-only commands (git show/diff/log/blame, cat, rg, ls) are allowed; commands that write files, redirect output, or reach the network are denied.`
    : input.targetDescription
  const sections = [REVIEW_RUBRIC, `## Change under review\n\n${change}`]
  if (input.customInstructions?.trim()) {
    sections.push(`## Additional review instructions\n\n${input.customInstructions.trim()}`)
  }
  sections.push(`## Diff\n\n\`\`\`diff\n${input.diff}\n\`\`\``)
  sections.push('Review the diff above (read surrounding files as needed) and reply with the JSON object only.')
  return sections.join('\n\n')
}
