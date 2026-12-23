import { notify } from './runner/channel'
import { ProfileBusy } from './runner/lock'
import { run } from './runner/main'

try {
  await run(process.argv.slice(2))
  process.exit(0)
} catch (error) {
  const detail = error instanceof Error ? error.message : 'Unexpected service error'
  const safe =
    /^(Port |Duplicate port|Missing |This database|[\w-]+ exited with code|Timed out waiting)/
      .test(detail)
  if (!(error instanceof ProfileBusy)) {
    notify({
      type: 'failed',
      message: safe
        ? detail
        : 'Startup failed. Check the service logs or try reinstalling the application.',
    })
  }
  console.error(detail)
  process.exit(1)
}
