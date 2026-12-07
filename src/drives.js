// Drive health from Windows' Storage cmdlets: overall health (which includes the drive's own SMART
// failure prediction), wear, temperature and uncorrected read/write errors. Needs administrator rights
// for the reliability counters (the app has them).

const { execFile } = require('child_process');

const SCRIPT = [
  '$list = @(Get-PhysicalDisk | ForEach-Object {',
  '  $r = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue',
  '  [pscustomobject]@{ id = "$($_.SerialNumber)".Trim(); name = $_.FriendlyName; media = "$($_.MediaType)"; bus = "$($_.BusType)";',
  '    health = "$($_.HealthStatus)"; status = ($_.OperationalStatus -join ", "); size = $_.Size;',
  '    wear = $r.Wear; temp = $r.Temperature; readErrors = $r.ReadErrorsUncorrected; writeErrors = $r.WriteErrorsUncorrected; hours = $r.PowerOnHours }',
  '})',
  'ConvertTo-Json -Compress -Depth 3 -InputObject $list'
].join('\n');

/** [{ id, name, media, bus, health, status, size, wear, temp, readErrors, writeErrors, hours, problems: [] }] */
function checkDrives() {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 60000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        let list = JSON.parse(String(out).trim() || '[]');
        if (!Array.isArray(list)) list = [list];
        resolve(list.filter((d) => d && d.name).map((d) => ({ ...d, id: d.id || d.name, problems: problems(d) })));
      } catch {
        resolve(null);
      }
    });
  });
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Plain-language problems for one drive (empty when it's fine). */
function problems(d) {
  const out = [];
  if (d.health && !/^healthy$/i.test(d.health)) out.push(/unhealthy/i.test(d.health) ? 'Windows reports it as failing' : `Windows reports its health as "${d.health}"`);
  if (d.status && /predictive failure|failed|degraded|lost communication|io error/i.test(d.status)) out.push(`status: ${d.status}`);
  const wear = num(d.wear);
  if (wear !== null && wear >= 90) out.push(`${wear}% of its rated life used`);
  const errors = (num(d.readErrors) || 0) + (num(d.writeErrors) || 0);
  if (errors > 0) out.push(`${errors} uncorrected read/write error${errors === 1 ? '' : 's'}`);
  return out;
}

module.exports = { checkDrives, problems };
