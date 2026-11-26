import type { PlanArtifact, ReviewArtifact, RunRecord, TestImpact } from '../../contracts/src/index.ts';

const list = (items: string[]) => items.length ? items.map((text) => '- ' + text).join('\n') : 'None recorded.';

export function renderPlan(plan: PlanArtifact): string {
  return [
    '# Implementation plan', plan.objective,
    '## Tasks', list(plan.implementationTasks.map((task) => task.taskId + ' — ' + task.description
      + ' Criteria: ' + task.acceptanceCriteria.join(', ') + '.'
      + (task.dependencies.length ? ' Depends on: ' + task.dependencies.join(', ') + '.' : '')
      + (task.targetPaths.length ? ' Paths: ' + task.targetPaths.join(', ') + '.' : ''))),
    '## Acceptance criteria', list(plan.acceptanceCriteria.map(({ id, description }) => id + ' — ' + description)),
    '## Assumptions', list(plan.assumptions), '## Architecture', list(plan.architectureNotes),
    '## Out of scope', list(plan.outOfScope), '## Risks', list(plan.risks),
    '## Open questions', list(plan.openQuestions), '## Observed sources', list(plan.sourceReferences),
  ].join('\n\n') + '\n';
}

export function renderImpact(impact: TestImpact): string {
  return [
    '# Test impact', list(impact.impacted.map((entry) =>
      entry.path + ' — ' + entry.rationale + (entry.gap ? ' Coverage gap.' : '')
      + (entry.existingChecks.length ? ' Existing checks: ' + entry.existingChecks.join(', ') + '.' : '')
      + (entry.proposedCases.length ? ' Proposed cases: ' + entry.proposedCases.join(', ') + '.' : ''))),
    '## Uncertainty', list(impact.uncertainty),
  ].join('\n\n') + '\n';
}

export function draftPullRequest(run: RunRecord, plan: PlanArtifact, review: ReviewArtifact): string {
  const findings = review.riskFindings.map((finding) => '[' + finding.severity + '] ' + finding.evidence
    + ' ' + finding.suggestedAction);
  return [
    '# ' + run.request.title, 'Request ' + run.request.sourceId + ' · Run ' + run.id,
    '## Behavior change', plan.objective, '## Scope', list(review.changedFiles),
    '## Observed validation', list(review.validationResults.map((check) => check.commandAlias + ' — ' + check.status
      + (check.exitCode === null ? '' : ' (exit ' + check.exitCode + ')'))),
    '## Risks and open questions', list([...findings, ...review.unresolvedQuestions]),
    '## Suggested next action', review.recommendedNextAction,
  ].join('\n\n') + '\n';
}

const expected = [
  ['request.md', 'Request snapshot'],
  ['plan.md', 'Implementation plan and tasks'],
  ['test-impact.md', 'Test impact'],
  ['changes.diff', 'Source diff'],
  ['validation.json', 'Validation result'],
  ['validation-stdout.txt', 'Validation stdout'],
  ['validation-stderr.txt', 'Validation stderr'],
  ['review.json', 'Risk review and evidence'],
  ['draft-pr.md', 'Draft pull request'],
  ['recovery.json', 'Interruption evidence'],
  ['manifest.json', 'Provenance and approvals'],
  ['events.json', 'Ordered audit and policy events'],
];

export function renderReport(run: RunRecord, prefix: string): string {
  const artifacts = new Map(run.artifacts.map((entry) => [entry.name, entry]));
  const path = (file: string) => (prefix ? prefix.replaceAll('\\', '/') + '/' : '') + file;
  return [
    '# AEW run ' + run.id,
    '**Status** ' + run.status + ' · **Validation** ' + (run.validation ?? 'not executed'),
    '**Source revision** ' + run.repository.sha + ' · **Request** ' + run.request.sourceId,
    ...(run.failure ? ['**Diagnostic** ' + run.failure] : []),
    '## Evidence', list(expected.map(([name, description]) => {
      const item = artifacts.get(name);
      return item ? '[' + description + '](<' + path(item.path) + '>)'
        : description + ' — ' + (run.mode === 'plan-only' ? 'skipped in plan-only mode' : 'not executed or unavailable');
    })),
    '## Approvals', list(run.approvals.map((decision) => decision.decision + ' by ' + decision.actor + ' at ' + decision.decidedAt
      + (decision.reason ? ' — ' + decision.reason : ''))),
    '## Policy events', 'Use aew report ' + run.id + ' --json for the ordered local event trail.',
  ].join('\n\n') + '\n';
}
