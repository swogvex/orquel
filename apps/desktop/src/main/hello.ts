import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  HELLO_AVAILABILITY,
  HELLO_RESULTS,
  type HelloAvailability,
  type HelloResult,
} from '../shared/lock';

/**
 * Windows Hello through WinRT's UserConsentVerifier, run by Windows PowerShell (decision D: WebAuthn
 * is refused on the app:// origin). It verifies the person at the PC; nothing is registered or
 * stored. The answer is one enum name, checked against the lists in shared/lock.
 */
// The message travels in an environment variable, never inside the script text.
const script = (call: string, type: string) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
$task = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.${type}]).Invoke($null, @([Windows.Security.Credentials.UI.UserConsentVerifier]::${call}))
$null = $task.Wait(-1)
[Console]::Out.Write($task.Result.ToString())
`;

/** Parses PowerShell's answer: only a known name counts, anything else is a failure. */
export function parseAnswer<T extends string>(out: string, known: readonly T[]): T | 'Failed' {
  const answer = out.trim();
  return (known as readonly string[]).includes(answer) ? (answer as T) : 'Failed';
}

function run(code: string, env: Record<string, string>, timeoutMs: number): Promise<string> {
  if (process.platform !== 'win32') return Promise.resolve('');
  // Full path: a powershell.exe earlier on PATH must never be the one that answers.
  const exe = join(
    process.env['SystemRoot'] ?? 'C:\\Windows',
    'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  );
  const encoded = Buffer.from(code, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    const child = spawn(
      exe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < 200) out += d.toString();
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', () => resolve(''));
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

export async function helloAvailability(): Promise<HelloAvailability> {
  const out = await run(
    script('CheckAvailabilityAsync()', 'UserConsentVerifierAvailability'),
    {},
    30_000,
  );
  return parseAnswer(out, HELLO_AVAILABILITY);
}

/** Shows the Windows Hello prompt (face, fingerprint or PIN) with `message`; waits up to 2 min. */
export async function verifyHello(message: string): Promise<HelloResult> {
  const out = await run(
    script('RequestVerificationAsync($env:ORQUEL_HELLO_MESSAGE)', 'UserConsentVerificationResult'),
    { ORQUEL_HELLO_MESSAGE: message },
    120_000,
  );
  return parseAnswer(out, HELLO_RESULTS);
}
