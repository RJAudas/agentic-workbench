import { FakeAdapter } from '../../agents/src/index.ts';
import { RunStore } from '../../artifacts/src/index.ts';
import { Workbench } from '../../core/src/index.ts';
import * as executor from '../../executor/src/index.ts';
import * as git from '../../git/src/index.ts';
import * as skills from '../../skills/src/index.ts';
import { evalConfig } from './index.ts';

const [, , home, id, image] = process.argv;
const store = new RunStore(home);
try {
  const run = store.get(id);
  const source = {
    ...git,
    createWorktree: async (...args: Parameters<typeof git.createWorktree>) => {
      await git.createWorktree(...args);
      process.exit(86);
    },
  };
  const workbench = new Workbench(store, source, executor, skills);
  await workbench.approve(id, evalConfig(run.repository.path, image), new FakeAdapter(), run.bindingHash!);
} finally {
  store.close();
}
