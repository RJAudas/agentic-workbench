import { spawn } from 'node:child_process';

export interface ProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: Buffer;
  truncated: boolean;
  stopped: 'timeout' | 'cancelled' | null;
  error: string | null;
}

export function minimalEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:path|pathext|systemroot|windir|comspec|tmp|temp|tmpdir|lang|lc_all|xdg_runtime_dir|home|userprofile)$/i.test(key)));
}

export function runProcess(
  binary: 'git' | 'docker', args: string[],
  options: { cwd?: string; signal?: AbortSignal; timeoutMs: number; maxBytes: number; env?: NodeJS.ProcessEnv },
): Promise<ProcessResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false, stopped: 'cancelled', error: null });
  }
  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      cwd: options.cwd, env: options.env ?? minimalEnv(),
      shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const buffers = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const bytes = { stdout: 0, stderr: 0 };
    let truncated = false;
    let stopped: ProcessResult['stopped'] = null;
    let error: string | null = null;
    const collect = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const remaining = options.maxBytes - bytes[stream];
      if (chunk.length > remaining) truncated = true;
      if (remaining > 0) {
        const slice = chunk.subarray(0, remaining);
        buffers[stream].push(slice);
        bytes[stream] += slice.length;
      }
    };
    const stop = (reason: NonNullable<ProcessResult['stopped']>) => {
      if (stopped) return;
      stopped = reason;
      child.kill('SIGKILL');
    };
    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), options.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
    child.on('error', (cause) => { error = cause.message; });
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    child.once('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      resolve({ code, stdout: Buffer.concat(buffers.stdout), stderr: Buffer.concat(buffers.stderr), truncated, stopped, error });
    });
  });
}
