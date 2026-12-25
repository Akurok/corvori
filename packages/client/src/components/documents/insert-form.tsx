import { ArrowLeftIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useState } from 'react'

const headings = {
  media: 'External media',
  widget: 'Interactive widget',
  link: 'Page link',
  html: 'HTML',
}
export type InsertKind = keyof typeof headings

export type InsertValues = { kind: string; source: string; title: string }

type Props = {
  kind: InsertKind
  back: () => void
  insert: (input: InsertValues) => void
}

function MediaType(
  { value, change }: { value: string; change: (value: string) => void },
) {
  return (
    <Select value={value} onValueChange={next => next && change(next)}>
      <Select.Trigger
        variant='input'
        aria-label='Media type'
        size='sm'
        className='w-full'
      >
        <Select.Value />
      </Select.Trigger>
      <Select.Content>
        <Select.Item value='image'>Image</Select.Item>
        <Select.Item value='audio'>Audio</Select.Item>
        <Select.Item value='video'>Video</Select.Item>
        <Select.Item value='file'>File</Select.Item>
      </Select.Content>
    </Select>
  )
}

export function InsertForm({ kind, back, insert }: Props) {
  const [media, setMedia] = useState('image')
  const [title, setTitle] = useState('')
  const [source, setSource] = useState('')
  const markup = kind === 'html' || kind === 'widget'
  const label = kind === 'widget'
    ? 'Widget title'
    : kind === 'media'
    ? 'Caption'
    : 'Link text'
  return (
    <form
      className='flex flex-col gap-3 overflow-auto p-3'
      onSubmit={event => {
        event.preventDefault()
        insert({ kind: kind === 'media' ? media : kind, title, source })
      }}
    >
      <div className='flex items-center gap-2 font-medium'>
        <RippleButton
          type='button'
          aria-label='Back to commands'
          size='icon-sm'
          variant='stealth'
          onClick={back}
        >
          <ArrowLeftIcon />
        </RippleButton>
        {headings[kind]}
      </div>
      {kind === 'media' && <MediaType value={media} change={setMedia} />}
      {kind !== 'html' && (
        <Input
          autoFocus
          size='sm'
          placeholder={label}
          aria-label={label}
          required={kind === 'widget'}
          value={title}
          onChange={event => setTitle(event.target.value)}
        />
      )}
      {markup
        ? (
          <Textarea
            autoFocus={kind === 'html'}
            className='min-h-28 font-mono text-sm'
            aria-label='HTML source'
            placeholder={kind === 'widget' ? 'HTML, SVG or JavaScript' : 'HTML source'}
            value={source}
            onChange={event => setSource(event.target.value)}
          />
        )
        : (
          <Input
            type={kind === 'media' ? 'url' : 'text'}
            size='sm'
            placeholder='https://…'
            aria-label={kind === 'media' ? 'Media URL' : 'Page URL'}
            value={source}
            onChange={event => setSource(event.target.value)}
          />
        )}
      <RippleButton type='submit' disabled={!source.trim()} size='sm'>
        Insert
      </RippleButton>
    </form>
  )
}
