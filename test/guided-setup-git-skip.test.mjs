import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWizardPlan,
  buildReviewChecklist,
  createInitialWizardState,
  skipGitStep,
} from '../public/guided-setup-logic.mjs';

function gitMissingState() {
  return createInitialWizardState({ gitAvailable: false, helpers: [] });
}

function reviewMentionsGitInstall(review) {
  return review.some((line) => /install git/i.test(line));
}

test('skipping Git on the Git step does not install Git and the review list has no Git install line', async () => {
  const state = gitMissingState();
  skipGitStep(state);
  const review = buildReviewChecklist(state);
  let gitCalls = 0;
  await applyWizardPlan(state, {
    async installGit() {
      gitCalls += 1;
      return { ok: true };
    },
    async saveTheme() {},
    async saveRouting() {},
  });
  assert.equal(gitCalls, 0);
  assert.equal(reviewMentionsGitInstall(review), false);
});

test('when Git is still missing and the user never skipped, apply installs Git and the review list says so', async () => {
  const state = gitMissingState();
  const review = buildReviewChecklist(state);
  let gitCalls = 0;
  await applyWizardPlan(state, {
    async installGit() {
      gitCalls += 1;
      return { ok: true };
    },
    async saveTheme() {},
    async saveRouting() {},
  });
  assert.equal(gitCalls, 1);
  assert.equal(reviewMentionsGitInstall(review), true);
});
