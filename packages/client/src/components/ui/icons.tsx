import * as glyphs from '@hugeicons/core-free-icons'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import type { ComponentProps, ReactElement } from 'react'

type HugeiconsProps = ComponentProps<typeof HugeiconsIcon>

export type IconProps = Omit<HugeiconsProps, 'icon' | 'altIcon' | 'showAlt'>
export type IconComponent = (props: IconProps) => ReactElement

function createIcon(icon: IconSvgElement): IconComponent {
  return function AppIcon(props) {
    const hasAccessibleProps = Object.entries(props).some(([name, value]) => {
      return value != null
        && (name.startsWith('aria-') || name === 'role' || name === 'title')
    })

    return (
      <HugeiconsIcon
        aria-hidden={hasAccessibleProps ? undefined : true}
        {...props}
        icon={icon}
      />
    )
  }
}

export const ActivityIcon = /* @__PURE__ */ createIcon(glyphs.Activity01Icon)
export const AlarmClockIcon = /* @__PURE__ */ createIcon(glyphs.AlarmClockIcon)
export const AlertCircleIcon = /* @__PURE__ */ createIcon(glyphs.AlertCircleIcon)
export const ArchiveIcon = /* @__PURE__ */ createIcon(glyphs.ArchiveIcon)
export const ArchiveRestoreIcon = /* @__PURE__ */ createIcon(glyphs.ArchiveRestoreIcon)
export const ArrowDownFromLineIcon = /* @__PURE__ */ createIcon(
  glyphs.ArrowDownFromLineIcon,
)
export const ArrowDownIcon = /* @__PURE__ */ createIcon(glyphs.ArrowDown01Icon)
export const ArrowLeftIcon = /* @__PURE__ */ createIcon(glyphs.ArrowLeft01Icon)
export const ArrowLeftRightIcon = /* @__PURE__ */ createIcon(glyphs.ArrowLeftRightIcon)
export const ArrowRightIcon = /* @__PURE__ */ createIcon(glyphs.ArrowRight01Icon)
export const ArrowUpCircleIcon = /* @__PURE__ */ createIcon(glyphs.CircleArrowUp01Icon)
export const ArrowUpIcon = /* @__PURE__ */ createIcon(glyphs.ArrowUp01Icon)
export const BanIcon = /* @__PURE__ */ createIcon(glyphs.BanIcon)
export const BellIcon = /* @__PURE__ */ createIcon(glyphs.BellIcon)
export const BellOffIcon = /* @__PURE__ */ createIcon(glyphs.BellOffIcon)
export const BoldIcon = /* @__PURE__ */ createIcon(glyphs.BoldIcon)
export const BookOpenIcon = /* @__PURE__ */ createIcon(glyphs.BookOpen01Icon)
export const BookOpenTextIcon = /* @__PURE__ */ createIcon(glyphs.BookOpenTextIcon)
export const BookmarkIcon = /* @__PURE__ */ createIcon(glyphs.Bookmark01Icon)
export const BotIcon = /* @__PURE__ */ createIcon(glyphs.BotIcon)
export const BrainIcon = /* @__PURE__ */ createIcon(glyphs.AiBrain03Icon)
export const BroomIcon = /* @__PURE__ */ createIcon(glyphs.BrushCleaningIcon)
export const BugIcon = /* @__PURE__ */ createIcon(glyphs.Bug01Icon)
export const CalendarClockIcon = /* @__PURE__ */ createIcon(glyphs.CalendarClockIcon)
export const CalendarDaysIcon = /* @__PURE__ */ createIcon(glyphs.CalendarDaysIcon)
export const ChartNoAxesCombinedIcon = /* @__PURE__ */ createIcon(
  glyphs.ChartNoAxesCombinedIcon,
)
export const ChatGptIcon = /* @__PURE__ */ createIcon(glyphs.ChatGptIcon)
export const CheckIcon = /* @__PURE__ */ createIcon(glyphs.CheckIcon)
export const ClaudeIcon = /* @__PURE__ */ createIcon(glyphs.ClaudeIcon)
export const ChevronDownIcon = /* @__PURE__ */ createIcon(glyphs.ChevronDownIcon)
export const ChevronLeftIcon = /* @__PURE__ */ createIcon(glyphs.ChevronLeftIcon)
export const ChevronRightIcon = /* @__PURE__ */ createIcon(glyphs.ChevronRightIcon)
export const ChevronUpIcon = /* @__PURE__ */ createIcon(glyphs.ChevronUpIcon)
export const ChevronsDownIcon = /* @__PURE__ */ createIcon(glyphs.ChevronsDownIcon)
export const ChevronsDownUpIcon = /* @__PURE__ */ createIcon(glyphs.ChevronsDownUpIcon)
export const ChevronsUpDownIcon = /* @__PURE__ */ createIcon(glyphs.UnfoldMoreIcon)
export const ChevronsUpIcon = /* @__PURE__ */ createIcon(glyphs.ChevronsUpIcon)
export const CircleCheckIcon = /* @__PURE__ */ createIcon(glyphs.CircleCheckIcon)
export const CircleDotIcon = /* @__PURE__ */ createIcon(glyphs.CircleDotIcon)
export const CircleHelpIcon = /* @__PURE__ */ createIcon(glyphs.CircleQuestionMarkIcon)
export const CircleIcon = /* @__PURE__ */ createIcon(glyphs.CircleIcon)
export const CircleOffIcon = /* @__PURE__ */ createIcon(glyphs.CircleOffIcon)
export const CircleXIcon = /* @__PURE__ */ createIcon(glyphs.CircleXIcon)
export const ClipboardListIcon = /* @__PURE__ */ createIcon(glyphs.ClipboardListIcon)
export const ClipboardPasteIcon = /* @__PURE__ */ createIcon(glyphs.ClipboardPasteIcon)
export const ClockIcon = /* @__PURE__ */ createIcon(glyphs.Clock01Icon)
export const CodeIcon = /* @__PURE__ */ createIcon(glyphs.CodeIcon)
export const CogIcon = /* @__PURE__ */ createIcon(glyphs.CogIcon)
export const CopyIcon = /* @__PURE__ */ createIcon(glyphs.CopyIcon)
export const CpuIcon = /* @__PURE__ */ createIcon(glyphs.CpuIcon)
export const DeepseekIcon = /* @__PURE__ */ createIcon(glyphs.DeepseekIcon)
export const DownloadIcon = /* @__PURE__ */ createIcon(glyphs.Download01Icon)
export const EllipsisIcon = /* @__PURE__ */ createIcon(glyphs.EllipsisIcon)
export const EllipsisVerticalIcon = /* @__PURE__ */ createIcon(
  glyphs.EllipsisVerticalIcon,
)
export const ExternalLinkIcon = /* @__PURE__ */ createIcon(glyphs.ExternalLinkIcon)
export const EyeIcon = /* @__PURE__ */ createIcon(glyphs.EyeIcon)
export const EyeOffIcon = /* @__PURE__ */ createIcon(glyphs.EyeOffIcon)
export const FileIcon = /* @__PURE__ */ createIcon(glyphs.File01Icon)
export const FileTextIcon = /* @__PURE__ */ createIcon(glyphs.FileTextIcon)
export const FolderCogIcon = /* @__PURE__ */ createIcon(glyphs.FolderCogIcon)
export const FolderDownIcon = /* @__PURE__ */ createIcon(glyphs.FolderDownIcon)
export const FolderIcon = /* @__PURE__ */ createIcon(glyphs.Folder01Icon)
export const FolderInputIcon = /* @__PURE__ */ createIcon(glyphs.FolderInputIcon)
export const FolderOpenIcon = /* @__PURE__ */ createIcon(glyphs.FolderOpenIcon)
export const FolderPlusIcon = /* @__PURE__ */ createIcon(glyphs.FolderPlusIcon)
export const FolderSearchIcon = /* @__PURE__ */ createIcon(glyphs.FolderSearchIcon)
export const FolderSyncIcon = /* @__PURE__ */ createIcon(glyphs.FolderSyncIcon)
export const FolderTreeIcon = /* @__PURE__ */ createIcon(glyphs.FolderTreeIcon)
export const FolderUpIcon = /* @__PURE__ */ createIcon(glyphs.FolderUpIcon)
export const ForwardIcon = /* @__PURE__ */ createIcon(glyphs.Forward01Icon)
export const GanttChartIcon = /* @__PURE__ */ createIcon(glyphs.ChartNoAxesGanttIcon)
export const GitBranchIcon = /* @__PURE__ */ createIcon(glyphs.GitBranchIcon)
export const GlobeIcon = /* @__PURE__ */ createIcon(glyphs.GlobeIcon)
export const GripVerticalIcon = /* @__PURE__ */ createIcon(glyphs.GripVerticalIcon)
export const HistoryIcon = /* @__PURE__ */ createIcon(glyphs.HistoryIcon)
export const HourglassIcon = /* @__PURE__ */ createIcon(glyphs.HourglassIcon)
export const HomeIcon = /* @__PURE__ */ createIcon(glyphs.Home07Icon)
export const InfinityIcon = /* @__PURE__ */ createIcon(glyphs.InfinityIcon)
export const ItalicIcon = /* @__PURE__ */ createIcon(glyphs.ItalicIcon)
export const KeyboardIcon = /* @__PURE__ */ createIcon(glyphs.KeyboardIcon)
export const LibraryIcon = /* @__PURE__ */ createIcon(glyphs.LibraryIcon)
export const LightbulbIcon = /* @__PURE__ */ createIcon(glyphs.LightbulbIcon)
export const LinkIcon = /* @__PURE__ */ createIcon(glyphs.LinkIcon)
export const ListChecksIcon = /* @__PURE__ */ createIcon(glyphs.ListChecksIcon)
export const ListFilterIcon = /* @__PURE__ */ createIcon(glyphs.ListFilterIcon)
export const ListIcon = /* @__PURE__ */ createIcon(glyphs.ListIcon)
export const ListTodoIcon = /* @__PURE__ */ createIcon(glyphs.ListTodoIcon)
export const LoaderCircleIcon = /* @__PURE__ */ createIcon(glyphs.LoaderCircleIcon)
export const LoaderIcon = /* @__PURE__ */ createIcon(glyphs.LoaderIcon)
export const LoaderPinwheelIcon = /* @__PURE__ */ createIcon(glyphs.LoaderPinwheelIcon)
export const KimiAiIcon = /* @__PURE__ */ createIcon(glyphs.KimiAiIcon)
export const LockKeyholeIcon = /* @__PURE__ */ createIcon(glyphs.LockKeyholeIcon)
export const LockKeyholeOpenIcon = /* @__PURE__ */ createIcon(glyphs.LockKeyholeOpenIcon)
export const LogInIcon = /* @__PURE__ */ createIcon(glyphs.LogInIcon)
export const LogOutIcon = /* @__PURE__ */ createIcon(glyphs.LogOutIcon)
export const MailOpenIcon = /* @__PURE__ */ createIcon(glyphs.MailOpenIcon)
export const Maximize2Icon = /* @__PURE__ */ createIcon(glyphs.ArrowExpandDiagonal01Icon)
export const MessageSquareIcon = /* @__PURE__ */ createIcon(glyphs.Message01Icon)
export const MessageSquareWarningIcon = /* @__PURE__ */ createIcon(
  glyphs.MessageSquareWarningIcon,
)
export const MessagesSquareIcon = /* @__PURE__ */ createIcon(glyphs.MessagesSquareIcon)
export const MinusIcon = /* @__PURE__ */ createIcon(glyphs.MinusIcon)
export const NetworkIcon = /* @__PURE__ */ createIcon(glyphs.NetworkIcon)
export const NotebookPenIcon = /* @__PURE__ */ createIcon(glyphs.NotebookPenIcon)
export const NotepadTextIcon = /* @__PURE__ */ createIcon(glyphs.NotepadTextIcon)
export const PaletteIcon = /* @__PURE__ */ createIcon(glyphs.PaletteIcon)
export const PanelLeftIcon = /* @__PURE__ */ createIcon(glyphs.PanelLeftIcon)
export const PanelLeftOpenIcon = /* @__PURE__ */ createIcon(glyphs.PanelLeftOpenIcon)
export const PanelRightIcon = /* @__PURE__ */ createIcon(glyphs.PanelRightIcon)
export const PaperclipIcon = /* @__PURE__ */ createIcon(glyphs.PaperclipIcon)
export const PauseIcon = /* @__PURE__ */ createIcon(glyphs.PauseIcon)
export const PencilIcon = /* @__PURE__ */ createIcon(glyphs.Edit02Icon)
export const PencilLineIcon = /* @__PURE__ */ createIcon(glyphs.PencilLineIcon)
export const PinIcon = /* @__PURE__ */ createIcon(glyphs.PinIcon)
export const PinOffIcon = /* @__PURE__ */ createIcon(glyphs.PinOffIcon)
export const PinUprightIcon = /* @__PURE__ */ createIcon(glyphs.Pin02Icon)
export const PlayIcon = /* @__PURE__ */ createIcon(glyphs.PlayIcon)
export const PlugIcon = /* @__PURE__ */ createIcon(glyphs.PlugIcon)
export const PlugZapIcon = /* @__PURE__ */ createIcon(glyphs.PlugZapIcon)
export const PlusIcon = /* @__PURE__ */ createIcon(glyphs.PlusIcon)
export const QuoteIcon = /* @__PURE__ */ createIcon(glyphs.QuoteIcon)
export const Redo2Icon = /* @__PURE__ */ createIcon(glyphs.Redo02Icon)
export const RefreshCwIcon = /* @__PURE__ */ createIcon(glyphs.RefreshCwIcon)
export const RemoveFormattingIcon = /* @__PURE__ */ createIcon(
  glyphs.RemoveFormattingIcon,
)
export const ReplyIcon = /* @__PURE__ */ createIcon(glyphs.ReplyIcon)
export const ArrowReloadHorizontalIcon = /* @__PURE__ */ createIcon(
  glyphs.ArrowReloadHorizontalIcon,
)
export const RotateCcwIcon = /* @__PURE__ */ createIcon(glyphs.RotateCcwIcon)
export const RotateCwIcon = /* @__PURE__ */ createIcon(glyphs.RotateCwIcon)
export const SaveIcon = /* @__PURE__ */ createIcon(glyphs.SaveIcon)
export const ScissorsIcon = /* @__PURE__ */ createIcon(glyphs.ScissorsIcon)
export const ScrollTextIcon = /* @__PURE__ */ createIcon(glyphs.ScrollTextIcon)
export const SearchIcon = /* @__PURE__ */ createIcon(glyphs.Search01Icon)
export const Settings2Icon = /* @__PURE__ */ createIcon(glyphs.SlidersHorizontalIcon)
export const SettingsIcon = /* @__PURE__ */ createIcon(glyphs.Settings01Icon)
export const QwenIcon = /* @__PURE__ */ createIcon(glyphs.QwenIcon)
export const ShrinkIcon = /* @__PURE__ */ createIcon(glyphs.ShrinkIcon)
export const SlidersHorizontalIcon = /* @__PURE__ */ createIcon(
  glyphs.SlidersHorizontalIcon,
)
export const SparklesIcon = /* @__PURE__ */ createIcon(glyphs.SparklesIcon)
export const SquareIcon = /* @__PURE__ */ createIcon(glyphs.SquareIcon)
export const SquarePenIcon = /* @__PURE__ */ createIcon(glyphs.SquarePenIcon)
export const SquareTerminalIcon = /* @__PURE__ */ createIcon(glyphs.SquareTerminalIcon)
export const TerminalIcon = /* @__PURE__ */ createIcon(glyphs.TerminalIcon)
export const TextCursorInputIcon = /* @__PURE__ */ createIcon(glyphs.InputCursorTextIcon)
export const TimerIcon = /* @__PURE__ */ createIcon(glyphs.Timer01Icon)
export const ToolboxIcon = /* @__PURE__ */ createIcon(glyphs.ToolboxIcon)
export const TrashIcon = /* @__PURE__ */ createIcon(glyphs.TrashIcon)
export const TriangleAlertIcon = /* @__PURE__ */ createIcon(glyphs.TriangleAlertIcon)
export const Undo2Icon = /* @__PURE__ */ createIcon(glyphs.Undo02Icon)
export const Unlink2Icon = /* @__PURE__ */ createIcon(glyphs.Unlink02Icon)
export const UnlinkIcon = /* @__PURE__ */ createIcon(glyphs.Unlink01Icon)
export const UploadIcon = /* @__PURE__ */ createIcon(glyphs.Upload01Icon)
export const UserIcon = /* @__PURE__ */ createIcon(glyphs.UserIcon)
export const VideoIcon = /* @__PURE__ */ createIcon(glyphs.Video01Icon)
export const WrenchIcon = /* @__PURE__ */ createIcon(glyphs.Wrench01Icon)
export const XIcon = /* @__PURE__ */ createIcon(glyphs.XIcon)
export const FoldHorizontalIcon = /* @__PURE__ */ createIcon(glyphs.FoldHorizontalIcon)
export const UnfoldHorizontalIcon = /* @__PURE__ */ createIcon(
  glyphs.UnfoldHorizontalIcon,
)
export const StopWatchIcon = /* @__PURE__ */ createIcon(glyphs.StopWatchIcon)
