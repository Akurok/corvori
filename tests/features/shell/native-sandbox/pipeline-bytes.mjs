import { Buffer } from 'node:buffer'
import process from 'node:process'
import { buffer } from 'node:stream/consumers'

switch (process.argv[2]) {
  case 'produce':
    process.stdout.write(Buffer.from([0, 255, 128, 65]))
    break
  case 'produce-text':
    process.stdout.write('stdout\n')
    process.stderr.write('stderr\n')
    break
  case 'lines': {
    process.stdout.on('error', () => process.exit(0))
    const write = () => {
      while (process.stdout.write('line\n')) { /* wait for backpressure */ }
    }
    process.stdout.on('drain', write)
    write()
    break
  }
  case 'consume':
    process.stdout.write((await buffer(process.stdin)).toString('hex') + '\n')
    break
}
