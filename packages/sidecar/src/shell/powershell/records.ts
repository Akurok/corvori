// Fixed binary tags keep input data separate from PowerShell's type system.
// Both ends enforce per-record limits before allocating collections or strings.
export const RECORD_CODEC = String.raw`
$cvLimit = 1048576
function Assert-CvKey([string]$key) {
  if (!$key -or $key.Length -gt 1024 -or $key -in @('PSTypeName','PSTypeNames','PSStandardMembers','PSObject','PSBase','PSAdapted','PSExtended')) {
    throw 'unsupported property name'
  }
}
function Write-CvValue($w, $value, [int]$depth) {
  if ($depth -gt 24 -or $w.BaseStream.Position -gt $cvLimit) { throw 'record exceeds limit' }
  if ($null -eq $value) { $w.Write([byte]0); return }
  if ($value -is [string]) {
    if ($value.Length -gt $cvLimit) { throw 'string exceeds limit' }
    $w.Write([byte]1); $w.Write($value); return
  }
  if ($value -is [bool]) { $w.Write([byte]2); $w.Write($value); return }
  $numbers = @([byte],[sbyte],[int16],[uint16],[int32],[uint32],[int64],[uint64],[single],[double],[decimal])
  $index = [array]::IndexOf($numbers, $value.GetType())
  if ($index -ge 0) { $w.Write([byte](3 + $index)); $w.Write($value); return }
  if ($value -is [datetime]) { $w.Write([byte]14); $w.Write($value.ToBinary()); return }
  if ($value -is [array]) {
    if ($value.Count -gt 65536 -or $value.Rank -ne 1) { throw 'unsupported array' }
    $w.Write([byte]15); $w.Write([int]$value.Count)
    foreach ($item in $value) { Write-CvValue $w $item ($depth+1) }
    return
  }
  if ($value -is [System.Management.Automation.ErrorRecord]) {
    $w.Write([byte]17); Write-CvValue $w $value.ToString() ($depth+1); return
  }
  $properties = [ordered]@{}
  if ($value -is [System.IO.FileSystemInfo]) {
    foreach ($key in @('Name','FullName','Extension','LastWriteTime')) { $properties[$key] = $value.$key }
    $properties.PSIsContainer = $value -is [System.IO.DirectoryInfo]
    if (!$properties.PSIsContainer) { $properties.Length = $value.Length }
  } elseif ($value -is [System.Collections.IDictionary]) {
    if ($value.Count -gt 4096) { throw 'too many properties' }
    foreach ($key in $value.Keys) {
      if ($key -isnot [string]) { throw 'unsupported key' }
      Assert-CvKey $key
      $properties[$key] = $value[$key]
    }
  } elseif ($value -is [pscustomobject]) {
    foreach ($prop in $value.PSObject.Properties) {
      if ($prop.MemberType -ne 'NoteProperty' -or $properties.Count -ge 4096) { throw 'unsupported property' }
      Assert-CvKey $prop.Name
      $properties[$prop.Name] = $prop.Value
    }
  } else { throw 'unsupported object type' }
  $w.Write([byte]16); $w.Write([int]$properties.Count)
  foreach ($key in $properties.Keys) {
    $w.Write([string]$key); Write-CvValue $w $properties[$key] ($depth+1)
  }
}
function Read-CvValue($r, [int]$depth) {
  if ($depth -gt 24) { throw 'record exceeds nesting limit' }
  switch ($r.ReadByte()) {
    0 { return $null }
    1 { return $r.ReadString() }
    2 { return $r.ReadBoolean() }
    3 { return $r.ReadByte() }
    4 { return $r.ReadSByte() }
    5 { return $r.ReadInt16() }
    6 { return $r.ReadUInt16() }
    7 { return $r.ReadInt32() }
    8 { return $r.ReadUInt32() }
    9 { return $r.ReadInt64() }
    10 { return $r.ReadUInt64() }
    11 { return $r.ReadSingle() }
    12 { return $r.ReadDouble() }
    13 { return $r.ReadDecimal() }
    14 { return [datetime]::FromBinary($r.ReadInt64()) }
    15 {
      $count = $r.ReadInt32()
      if ($count -lt 0 -or $count -gt 65536 -or $count -gt ($r.BaseStream.Length - $r.BaseStream.Position)) { throw 'invalid array' }
      $items = [object[]]::new($count)
      for ($i=0; $i -lt $count; $i++) { $items[$i] = Read-CvValue $r ($depth+1) }
      return ,$items
    }
    16 {
      $count = $r.ReadInt32()
      if ($count -lt 0 -or $count -gt 4096) { throw 'invalid property count' }
      $props = [ordered]@{}
      for ($i=0; $i -lt $count; $i++) {
        $key = $r.ReadString(); Assert-CvKey $key
        if ($props.Contains($key)) { throw 'duplicate property' }
        $props[$key] = Read-CvValue $r ($depth+1)
      }
      return [pscustomobject]$props
    }
    17 {
      $message = Read-CvValue $r ($depth+1)
      if ($message -isnot [string]) { throw 'invalid error message' }
      return [System.Management.Automation.ErrorRecord]::new([Exception]::new($message),'NativeCommandError','NotSpecified',$null)
    }
    default { throw 'unknown record tag' }
  }
}
`

export const RECORD_READER = String.raw`
function Read-CvPipeline {
  $cvStream = [IO.BinaryReader]::new([Console]::OpenStandardInput())
  while ($true) {
    try {
    $first = $cvStream.BaseStream.ReadByte()
    if ($first -lt 0) { break }
    $length = $first + 256*$cvStream.ReadByte() + 65536*$cvStream.ReadByte() + 16777216*$cvStream.ReadByte()
    if ($length -lt 1 -or $length -gt $cvLimit) { throw 'invalid record size' }
    $bytes = $cvStream.ReadBytes($length)
    if ($bytes.Length -ne $length) { throw 'truncated record' }
    $reader = [IO.BinaryReader]::new([IO.MemoryStream]::new($bytes))
    try {
      $item = Read-CvValue $reader 0
      if ($reader.BaseStream.Position -ne $length) { throw 'invalid record length' }
    } finally { $reader.Dispose() }
    } catch { Stop-CvBoundary $cvInputBoundary $_ }
    ,$item
  }
}
`

export const RECORD_WRITER = String.raw`
function Write-CvPipeline {
  begin { $cvOut = [IO.BinaryWriter]::new([Console]::OpenStandardOutput()) }
  process {
    $frame = [IO.MemoryStream]::new()
    $writer = [IO.BinaryWriter]::new($frame)
    try {
      Write-CvValue $writer $_ 0
      if ($frame.Length -gt $cvLimit) { throw 'record exceeds limit' }
      try {
        $cvOut.Write([int]$frame.Length); $cvOut.Write($frame.ToArray()); $cvOut.Flush()
      } catch [IO.IOException] { exit 0 }
    } catch { Stop-CvBoundary $cvOutputBoundary $_ } finally { $writer.Dispose() }
  }
}
`
