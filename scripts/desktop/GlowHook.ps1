# Forward the hook protocol as bytes. A Windows shell can otherwise attach
# node.exe to a new visible console and leave it waiting on interactive input.
param([Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference = 'Stop'
$launcher = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\launch.mjs'))
$child = $null
$started = $false
try {
    if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) { return }
    if (-not [IO.Path]::IsPathRooted($NodePath) -or -not [IO.File]::Exists($NodePath) -or
        -not [IO.File]::Exists($launcher)) { return }
    # Hosts can keep their own stdin open. Read just one bounded UTF-8
    # message, accepting either a newline or EOF, before spawning anything.
    $pipe = [Console]::OpenStandardInput()
    $buf = [byte[]]::new(8192)
    $payload = [IO.MemoryStream]::new()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $read = $pipe.ReadAsync($buf,0,$buf.Length)
        if (-not $read.Wait([Math]::Max(0,700-[int]$clock.ElapsedMilliseconds))) { return }
        $count = $read.Result
        if (-not $count) { break }
        $eol = [Array]::IndexOf($buf,[byte]10,0,$count)
        if ($eol -ge 0) { $count = $eol }
        if (($payload.Length+$count) -gt 2097152) { return }
        $payload.Write($buf,0,$count)
    } while ($eol -lt 0)
    if (-not $payload.Length) { return }
    # Framework's StandardInput writer otherwise prepends its code-page
    # preamble to the redirected pipe, even on a BaseStream write.
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $NodePath
    $info.Arguments = '--disable-warning=ExperimentalWarning "' + $launcher + '" hook'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $child = [Diagnostics.Process]::new()
    $child.StartInfo = $info
    $started = $child.Start()
    if (-not $started) { return }
    $stdout = [Console]::OpenStandardOutput()
    $output = $child.StandardOutput.BaseStream.CopyToAsync($stdout)
    $errors = $child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    $payload.Position = 0
    $feed = $payload.CopyToAsync($child.StandardInput.BaseStream)
    if (-not $feed.Wait(850)) { return }
    $child.StandardInput.Close()
    if (-not $child.WaitForExit(1200)) { return }
    [void]$output.Wait(200)
    [void]$errors.Wait(100)
    $stdout.Flush()
} catch {
    # Optional local checks must neither echo the input nor strand a worker.
} finally {
    if ($started -and -not $child.HasExited) {
        try { $child.Kill(); [void]$child.WaitForExit(150) } catch {}
    }
    if ($null -ne $child) { $child.Dispose() }
}
