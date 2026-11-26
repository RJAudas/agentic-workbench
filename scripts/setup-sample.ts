import { resolve } from 'node:path';
import { errorMessage } from '../packages/contracts/src/index.ts';
import { setupFixture } from '../packages/git/src/index.ts';

try {
  const home = resolve(process.env.AEW_HOME ?? '.aew');
  const destination = process.argv[2] ?? resolve(home, 'fixtures', 'notification-service');
  const repo = await setupFixture(destination);
  console.log(repo.path);
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 2;
}
