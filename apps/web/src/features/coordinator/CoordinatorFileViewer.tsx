import { cn } from 'cn';
import { paths } from '@/app/paths.ts';
import { ArrowUpRight, Check, ChevronDown, MessageSquareText } from 'lucide-react';
import { type ReactNode, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { type MarkdownFrame, SourceDialog } from '@/features/files/FileViewer.tsx';
import { coordinatorSource } from '@/features/files/source.ts';
import type { CoordinatorArtifact } from '@/lib/api/types.ts';
import { artifactId, artifactKind, newerThan, versionsOf } from '@/lib/coordinator-artifacts.ts';
import { formatSize } from '@/lib/files.ts';
import { dayLabel, formatClock } from '@/lib/format.ts';
import { AnnotatedText } from './AnnotatedText.tsx';
import type { FileView } from './CoordinatorWorkPage.tsx';
import { HoverTip } from './HoverTip.tsx';
import { type Annotating, useAnnotating } from './use-annotating.ts';

/**
 * The viewer of a Coordinator's stored files (kb/docs/coordinator/ui/02-work.md「看文件：查看器」): the one
 * an issue's files open in, over the group it was opened on. An Artifact is the snapshot taken when
 * it was submitted, so its device is never asked: the file changed, deleted, its Worker archived or
 * the device offline, it opens the same. Its head says what it is and who submitted it; a file the
 * user attached has the plain head (name, size, type). The arrows change the file, the ID beside the title
 * its version; on a phone the versions take a row of their own. A Markdown Artifact can be annotated
 * (AnnotatedText.tsx): 批注 in the head opens the list beside the text; on a phone a strip under it does. Reads through the runtime's `api`, so the
 * page that holds the data gives it to the work page (pages/CoordinatorPage.tsx).
 */
export function CoordinatorFileViewer({
  coordinatorId,
  files,
  list,
  index,
  onIndex,
  onVersion,
  onClose,
  onWorker,
  focus,
  onThread,
  ended,
}: FileView & {
  coordinatorId: string;
  /** Nothing more can be said to it: annotations are read only. */
  ended: boolean;
}) {
  const wide = useMediaQuery(WIDE_SCREEN);
  const file = files[index]!;
  const shown = 'n' in file ? file : null;
  const versions = shown ? versionsOf(shown, list) : [];
  const newer = shown && newerThan(shown, list);
  const markable = shown && !shown.clearedAt && artifactKind(shown.mime) === 'doc' ? artifactId(shown) : undefined;
  const annotating = useAnnotating({ id: coordinatorId, artifact: markable, ended, focus, onThread });
  const escape = useRef<(() => boolean) | null>(null);
  const onEscape = useCallback(() => escape.current?.() ?? false, []);
  const annotated: MarkdownFrame | undefined =
    annotating &&
    ((text, area) => (
      <AnnotatedText key={annotating.artifact} annotating={annotating} area={area} escape={escape}>
        {text}
      </AnnotatedText>
    ));
  // With the latest cleared too there is nothing to send the reader to.
  const better = newer && !newer.clearedAt ? newer : null;
  const picker = shown && versions.length > 1 && (
    <VersionPicker shown={shown} versions={versions} old={newer !== null} wide={wide} onVersion={onVersion} />
  );
  const toLatest = better && (
    <button
      type="button"
      className="shrink-0 px-1 text-sm font-bold underline underline-offset-[3px] max-sm:min-h-9 max-sm:px-2"
      onClick={() => onVersion(artifactId(better))}
    >
      看最新版
    </button>
  );
  return (
    <SourceDialog
      sources={files.map((each) => coordinatorSource(coordinatorId, each))}
      index={index}
      onIndex={onIndex}
      onClose={onClose}
      phoneNewTab={false}
      tools={annotating && wide ? <AnnotationToggle annotating={annotating} /> : undefined}
      markdown={annotated}
      onEscape={onEscape}
      notice={
        wide && better ? (
          <>
            <span className="min-w-0">
              这是旧版，最新的是 {artifactId(better)}，{better.worker} {when(better)} 交的
            </span>
            {toLatest}
          </>
        ) : undefined
      }
      bar={
        !wide && picker ? (
          <div
            data-viewer-versions
            className={cn(
              'flex shrink-0 items-center gap-2 border-b border-rule py-1 pr-2 pl-4',
              better && 'bg-caution-ground text-caution-ink',
            )}
          >
            {picker}
            {toLatest}
          </div>
        ) : undefined
      }
      describe={() => {
        if (!shown) return undefined;
        return {
          title: <span className="font-sans">{shown.title}</span>,
          beside: (
            <>
              {versions.length > 1 ? (
                wide && picker
              ) : (
                <span className="shrink-0 text-sm text-muted-foreground tabular">{artifactId(shown)}</span>
              )}
              {!shown.clearedAt && (
                <a
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1 text-xs font-semibold hover:bg-muted max-sm:size-9 max-sm:justify-center"
                  href={paths.coordinatorArtifact(coordinatorId, artifactId(shown))}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ArrowUpRight size={16} />
                  <span className="max-sm:sr-only">在新页面打开</span>
                </a>
              )}
            </>
          ),
          detail: (
            <>
              <div>
                <button
                  type="button"
                  className="font-semibold underline decoration-input underline-offset-4 hover:decoration-foreground"
                  onClick={() => onWorker(shown.worker)}
                >
                  {shown.worker}
                </button>{' '}
                交的 · {when(shown)}
                {shown.clearedAt ? null : ' · 显示的是交的时候存下的内容'}
              </div>
              <div>
                {shown.clearedAt ? (
                  '交的时候 '
                ) : (
                  <>
                    <span className="font-mono break-all">{shown.path}</span> ·{' '}
                  </>
                )}
                <span className="font-mono tabular">{formatSize(shown.size)}</span>
                {files.length > 1 && (
                  <span className="tabular">
                    {' '}
                    · 第 {index + 1} 个文件，共 {files.length} 个
                  </span>
                )}
              </div>
            </>
          ),
        };
      }}
    />
  );
}

/** Opens the list beside the text, and says what of it is not sent. */
function AnnotationToggle({ annotating }: { annotating: Annotating }): ReactNode {
  const { draft, sent, ended, panel, setPanel } = annotating;
  const waiting = draft.annotations.length;
  // Nothing was written and nothing can be.
  if (ended && waiting === 0 && sent.length === 0) return null;
  return (
    <>
      <HoverTip tip={ended ? '' : '选中正文里的文字就能写批注'}>
        <Button
          variant="secondary"
          size="sm"
          aria-pressed={panel}
          className="aria-pressed:bg-pressed"
          onClick={() => setPanel(!panel)}
        >
          <MessageSquareText className="size-3.5" />
          批注
          {waiting > 0 ? <span className="font-medium text-caution-ink tabular">· {waiting} 条没发</span> : null}
        </Button>
      </HoverTip>
      <span aria-hidden className="h-5 w-px bg-rule" />
    </>
  );
}

const when = ({ createdAt }: CoordinatorArtifact) => `${dayLabel(new Date(createdAt))} ${formatClock(createdAt)}`;

/** The version shown, as a button that lists them all, and whether it is the latest. Only for a file with more than one. */
function VersionPicker({
  shown,
  versions,
  old,
  wide,
  onVersion,
}: {
  shown: CoordinatorArtifact;
  versions: readonly CoordinatorArtifact[];
  old: boolean;
  wide: boolean;
  onVersion: (id: string) => void;
}) {
  const id = artifactId(shown);
  const latest = versions[0]!;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`正在看 ${id}，换一版`}
          className={cn(
            'inline-flex shrink-0 items-center gap-[3px] rounded-[3px] border border-input bg-card font-semibold text-foreground tabular outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent [&_svg]:size-3.5 [&_svg]:text-muted-foreground',
            wide ? 'h-6 pr-[5px] pl-2 text-[0.8125rem]' : 'h-9 pr-2 pl-[11px] text-sm',
          )}
        >
          {id}
          <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label="这个文件的各版"
          collisionPadding={8}
          className="max-h-[min(380px,var(--radix-dropdown-menu-content-available-height))] w-[400px] max-w-[calc(100vw-16px)]"
        >
          {versions.map((version) => (
            <DropdownMenuItem
              key={version.fileId}
              role="menuitemradio"
              aria-checked={version === shown}
              className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-2 py-[7px] pr-2.5 pl-2 max-sm:py-2.5"
              onSelect={() => onVersion(artifactId(version))}
            >
              <span className="pt-0.5">{version === shown && <Check aria-hidden />}</span>
              <span className="min-w-0">
                <span className="block text-sm leading-5 [overflow-wrap:anywhere]">
                  <b className="mr-2 font-semibold tabular">{artifactId(version)}</b>
                  {version === latest && (
                    <span className="mr-2 rounded-[3px] bg-muted px-[5px] py-px text-xs">最新</span>
                  )}
                  {version.title}
                </span>
                <span className="block text-xs leading-[18px] text-muted-foreground">
                  {version.worker} · {when(version)}
                  {version.clearedAt && !latest.clearedAt ? ' · 内容已清理' : ''}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className={wide ? 'shrink-0 text-xs text-muted-foreground' : 'flex-1 text-[0.8125rem]'}>
        {old ? '旧版' : '最新'}，共 {versions.length} 版
      </span>
    </>
  );
}
