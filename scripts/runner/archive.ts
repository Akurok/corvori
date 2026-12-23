import { output } from './processes'

const windowsExtractScript = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.IO.Compression.FileSystem',
  '$dest = [System.IO.Path]::GetFullPath($env:CORVORI_ZIP_DEST)',
  'if (-not $dest.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $dest += [System.IO.Path]::DirectorySeparatorChar }',
  '[System.IO.Directory]::CreateDirectory($dest) | Out-Null',
  '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:CORVORI_ZIP_PATH)',
  'try {',
  '  foreach ($entry in $zip.Entries) {',
  '    $target = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($dest, $entry.FullName))',
  '    if (-not $target.StartsWith($dest, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Unsafe zip entry: $($entry.FullName)" }',
  "    if ([string]::IsNullOrEmpty($entry.Name) -or $entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\\')) {",
  '      [System.IO.Directory]::CreateDirectory($target) | Out-Null',
  '    } else {',
  '      [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($target)) | Out-Null',
  '      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)',
  '    }',
  '  }',
  '} finally {',
  '  $zip.Dispose()',
  '}',
].join('\n')

function withoutModulePath() {
  const cleared: Record<string, undefined> = {}
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === 'psmodulepath') cleared[key] = undefined
  }
  return cleared
}

/** Unpacks a downloaded archive, picking the tool from its extension. */
export async function extractArchive(
  archivePath: string,
  destination: string,
  cwd: string,
) {
  if (archivePath.endsWith('.zip')) {
    await extractZip(archivePath, destination, cwd)
    return
  }
  await extractTar(archivePath, destination, cwd)
}

export async function extractZip(
  zipPath: string,
  destination: string,
  cwd: string,
) {
  if (process.platform === 'win32') {
    const encoded = Buffer.from(windowsExtractScript, 'utf16le').toString('base64')
    await output(
      ['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        cwd,
        env: {
          ...withoutModulePath(),
          CORVORI_ZIP_PATH: zipPath,
          CORVORI_ZIP_DEST: destination,
        },
      },
    )
    return
  }

  await output(['unzip', '-q', zipPath, '-d', destination], { cwd })
}

export async function extractTar(
  archivePath: string,
  destination: string,
  cwd: string,
) {
  await output(['tar', '-xf', archivePath, '-C', destination], { cwd })
}
