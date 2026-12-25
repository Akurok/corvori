import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { BotIcon, CheckIcon, DownloadIcon, HistoryIcon, LinkIcon, RotateCcwIcon, SaveIcon, Settings2Icon, TrashIcon, UploadIcon, XIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Select } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Tabs } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { toast, toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Update } from '@cv/convex/validators/documents'
import { useMutation, useQuery } from 'convex/react'
import { useId, useState } from 'react'
import type { Details, Page } from './types'
import { PersonalSettings, ReferenceSettings, type WritingPreferences } from './writing-settings'

type Props = {
  current: Page
  data: Details
  cover?: string
  writing: WritingPreferences
  pick: (type: 'markdown' | 'cover') => void
  exportMarkdown: () => void
  saved: boolean
}

export function PageSettings(props: Props) {
  return (
    <Popover>
      <Popover.Trigger
        render={
          <RippleButton variant='stealth' size='icon-sm' aria-label='Page settings' />
        }
      >
        <Settings2Icon />
      </Popover.Trigger>
      <Popover.Content
        align='end'
        sideOffset={8}
        className='max-h-[min(90dvh,var(--available-height))] w-96 gap-3 overflow-hidden rounded-2xl p-0 pt-3'
      >
        <Popover.Header className='flex-row items-center justify-between pr-3 pl-5'>
          <Popover.Title className='text-base'>Page settings</Popover.Title>
          <Popover.Close
            aria-label='Close settings'
            render={<RippleButton size='icon-sm' variant='stealth' />}
          >
            <XIcon />
          </Popover.Close>
        </Popover.Header>
        <PageTabs {...props} />
      </Popover.Content>
    </Popover>
  )
}

function PageTabs(props: Props) {
  const [tab, setTab] = useState('page')
  const { current, data, writing, saved } = props
  const panel = 'space-y-4 overflow-y-auto overscroll-contain p-4'
  return (
    <Tabs value={tab} onValueChange={setTab} variant='pill' className='min-h-0 gap-0'>
      <Tabs.List
        aria-label='Settings sections'
        className='w-[calc(100%-2rem)] shrink-0 p-1'
      >
        <Tabs.Trigger value='page' className='h-8 px-2'>Page</Tabs.Trigger>
        <Tabs.Trigger value='writing' className='h-8 px-2'>Writing</Tabs.Trigger>
        <Tabs.Trigger value='history' className='h-8 px-2'>History</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Panels className='w-full flex-auto overflow-hidden'>
        <Tabs.Content value='page' className={panel}>
          <PageFields {...props} />
        </Tabs.Content>
        <Tabs.Content value='writing' className={panel}>
          <PersonalSettings writing={writing} />
          <ReferenceSettings current={current} pages={writing.pages} data={data} />
        </Tabs.Content>
        <Tabs.Content value='history' className={panel}>
          <Checkpoints data={data} saved={saved} />
        </Tabs.Content>
      </Tabs.Panels>
    </Tabs>
  )
}

type Save = (patch: Omit<Update, 'documentId'>) => Promise<boolean>

function PageFields({ data, current, cover, pick, exportMarkdown }: Props) {
  const update = useMutation(api.documents.update)
  const labelId = useId()
  const save: Save = async patch => {
    try {
      await update({ documentId: current._id, ...patch })
      return true
    } catch (error) {
      toastError(error, 'Could not save page settings')
      return false
    }
  }
  return (
    <>
      <div className='space-y-2'>
        <Label variant='settings' htmlFor={labelId}>Short title in navigation</Label>
        <Input
          id={labelId}
          size='sm'
          placeholder={current.title}
          defaultValue={current.label}
          maxLength={120}
          onBlur={event => {
            const label = event.target.value.trim()
            if (label !== (current.label ?? '')) void save({ label })
          }}
        />
      </div>
      <CoverControls current={current} cover={cover} pick={pick} save={save} />
      <Separator />
      <WritingDefaults data={data} current={current} save={save} />
      <Separator />
      <MarkdownActions pick={pick} exportMarkdown={exportMarkdown} />
    </>
  )
}

type DefaultsProps = Pick<Props, 'data' | 'current'> & { save: Save }

function WritingDefaults({ current, data, save }: DefaultsProps) {
  const instructionsId = useId()
  return (
    <>
      {current.owned && <DefaultAgent data={data} save={save} />}
      <div className='space-y-2'>
        <Label variant='settings' htmlFor={instructionsId}>Writing instructions</Label>
        <Textarea
          id={instructionsId}
          className='max-h-40 min-h-20 text-sm'
          defaultValue={data.page.instructions}
          placeholder={data.instructions || 'Inherit from parent'}
          maxLength={16000}
          onBlur={event => {
            const instructions = event.target.value
            if (instructions !== (data.page.instructions ?? '')) {
              void save({ instructions })
            }
          }}
        />
      </div>
    </>
  )
}

function MarkdownActions(
  { pick, exportMarkdown }: Pick<Props, 'pick' | 'exportMarkdown'>,
) {
  return (
    <div className='space-y-2'>
      <Label variant='settings'>Markdown</Label>
      <div className='grid grid-cols-2 gap-2'>
        <Popover.Close
          render={<RippleButton variant='input' size='sm' />}
          onClick={() => pick('markdown')}
          aria-label='Import Markdown at cursor'
        >
          <UploadIcon />Import
        </Popover.Close>
        <Popover.Close
          render={<RippleButton variant='input' size='sm' />}
          onClick={exportMarkdown}
          aria-label='Export Markdown'
        >
          <DownloadIcon />Export
        </Popover.Close>
      </div>
    </div>
  )
}

type CoverProps = Pick<Props, 'current' | 'cover' | 'pick'> & { save: Save }

function CoverControls({ current, cover, pick, save }: CoverProps) {
  const [link, setLink] = useState(false)
  async function change(url: string) {
    if (await save({ cover: url })) setLink(false)
  }
  return (
    <div className='space-y-2'>
      <Label variant='settings'>Cover</Label>
      <div className='flex items-center gap-2'>
        {cover && (
          <img
            key={cover}
            alt=''
            src={cover}
            className='h-10 w-16 shrink rounded-lg object-cover'
            onError={event => {
              event.currentTarget.hidden = true
            }}
          />
        )}
        <Popover.Close
          render={<RippleButton size='sm' variant='input' />}
          aria-label='Upload cover'
          onClick={() => pick('cover')}
        >
          <UploadIcon />Upload
        </Popover.Close>
        <RippleButton
          size='sm'
          variant='input'
          aria-expanded={link}
          onClick={() => setLink(!link)}
        >
          <LinkIcon />URL
        </RippleButton>
        {current.cover && (
          <RippleButton
            size='icon-sm'
            variant='stealth'
            className='ml-auto'
            aria-label='Remove cover'
            onClick={() => void change('')}
          >
            <TrashIcon />
          </RippleButton>
        )}
      </div>
      {link && <CoverLink source={current.cover} change={change} />}
    </div>
  )
}

type CoverLinkProps = { source?: string; change: (url: string) => Promise<void> }

function CoverLink({ source, change }: CoverLinkProps) {
  return (
    <form
      className='flex items-center gap-2'
      onSubmit={event => {
        event.preventDefault()
        const value = new FormData(event.currentTarget).get('cover')
        if (typeof value === 'string') void change(value.trim())
      }}
    >
      <Input
        autoFocus
        type='url'
        name='cover'
        aria-label='Cover URL'
        required
        maxLength={4096}
        placeholder='https://…'
        defaultValue={source?.startsWith('http') ? source : ''}
        size='sm'
      />
      <RippleButton type='submit' size='icon-sm' aria-label='Apply cover URL'>
        <CheckIcon />
      </RippleButton>
    </form>
  )
}

function DefaultAgent({ data, save }: { data: Details; save: Save }) {
  const agents = useQuery(api.agents.list)
  const id = useId()
  const selected = agents?.find(agent => agent._id === data.page.agentId)
  return (
    <div className='space-y-2'>
      <Label variant='settings' htmlFor={id}>Default agent</Label>
      <Select
        value={data.page.agentId ?? ''}
        onValueChange={value => {
          const agentId = agents?.find(agent => agent._id === value)?._id
          if (value === '' || agentId) void save({ agentId: agentId ?? null })
        }}
      >
        <Select.Trigger id={id} size='sm' variant='input' className='w-full'>
          <BotIcon />
          <Select.Value>{selected?.name ?? 'Inherit'}</Select.Value>
        </Select.Trigger>
        <Select.Content>
          <Select.Item value=''>Inherit</Select.Item>
          {agents?.map(agent => (
            <Select.Item key={agent._id} value={agent._id}>{agent.name}</Select.Item>
          ))}
        </Select.Content>
      </Select>
    </div>
  )
}

function Checkpoints({ data, saved }: Pick<Props, 'data' | 'saved'>) {
  const checkpoint = useMutation(api.documents.checkpoint)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  async function create() {
    if (!saved || saving || !name.trim()) return
    setSaving(true)
    try {
      await checkpoint({ documentId: data.page._id, title: name.trim() })
      setName('')
      toast.success('Checkpoint saved')
    } catch (error) {
      toastError(error, 'Could not save checkpoint')
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <form
        className='space-y-3'
        onSubmit={event => {
          event.preventDefault()
          void create()
        }}
      >
        <Input
          size='sm'
          placeholder='Checkpoint name'
          aria-label='Checkpoint name'
          value={name}
          disabled={saving}
          maxLength={160}
          onChange={event => setName(event.target.value)}
        />
        <RippleButton type='submit' size='sm' disabled={!saved || saving || !name.trim()}>
          <SaveIcon />Save checkpoint
        </RippleButton>
      </form>
      <Separator />
      {!data.checkpoints.length && (
        <p className='text-muted-foreground flex items-center gap-2 text-sm'>
          <HistoryIcon className='size-4' />No checkpoints yet
        </p>
      )}
      {data.checkpoints.map(item => (
        <CheckpointRow key={item._id} item={item} saved={saved} />
      ))}
    </>
  )
}

type CheckpointProps = { item: Details['checkpoints'][number]; saved: boolean }

function CheckpointRow({ item, saved }: CheckpointProps) {
  const restore = useMutation(api.documents.restore)
  return (
    <div className='flex items-center gap-3'>
      <div className='min-w-0 flex-1'>
        <p className='truncate font-medium'>{item.title}</p>
        <p className='text-muted-foreground text-xs'>
          {new Date(item._creationTime).toLocaleString()}
        </p>
      </div>
      <ConfirmDialog
        layer={60}
        title='Restore checkpoint?'
        description={'Restore “' + item.title
          + '” and save the current text as a checkpoint.'}
        confirmText='Restore'
        confirmDisabled={!saved}
        onConfirm={() =>
          void restore({ id: item._id })
            .catch(error => toastError(error, 'Could not restore checkpoint'))}
      >
        <RippleButton variant='input' size='sm' disabled={!saved}>
          <RotateCcwIcon />Restore
        </RippleButton>
      </ConfirmDialog>
    </div>
  )
}
