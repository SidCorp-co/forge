/* The design layer — presentational, data-agnostic. Components here never
   touch data; features wire data into them. Import from "@/design". */

export { Icon, type IconName } from "./icons/icon";
export { TemplateIcon } from "./icons/template-icon";
export { STAGES } from "./stages";
export { AGENT_TINT, type HealthKey, type AvatarHue } from "./status";

export { Button, SecondaryRegion } from "./primitives/button";
export { MonoTag } from "./primitives/mono-tag";
export { Avatar } from "./primitives/avatar";
export { initialsOf } from "./initials";
export { ProjectMark } from "./primitives/project-mark";
export { HealthDot } from "./primitives/health-dot";
export { Stat } from "./primitives/stat";
export { PageSection, PageSectionHeader, PageSectionTitle, PageSectionBody } from "./primitives/page-section";
export { PageTitle, SectionTitle } from "./primitives/heading";
export { InPlaceTopBar, TopBarActions, TopBarSlotProvider, usePageFilesFeedback, usePageOwnsFeedback, useTopBarSlotTargets } from "./primitives/top-bar-slot";
export { Kicker } from "./primitives/kicker";
export { Kbd } from "./primitives/kbd";
export { Spinner } from "./primitives/spinner";
export { Skeleton } from "./primitives/skeleton";
export { ProgressBar } from "./primitives/progress-bar";
export { Sparkline } from "./primitives/sparkline";
export { Heartbeat } from "./primitives/heartbeat";
export { Waffle } from "./primitives/waffle";
export { DotStrip } from "./primitives/dot-strip";
export { BulletBar } from "./primitives/bullet-bar";
export { StreamBand } from "./primitives/stream-band";
export { SankeyFlow } from "./primitives/sankey-flow";
export { EmptyState, ErrorState, LoadingState } from "./primitives/states";
export { EmptyPanelLine } from "./primitives/empty-panel-line";
export { LiveDot } from "./primitives/live-dot";
export { showToast, type ToastView } from "./primitives/toast";
export { Input } from "./primitives/input";
export { Field } from "./primitives/field";
export { Toggle } from "./primitives/toggle";
export { SegmentedControl, type SegmentOption } from "./primitives/segmented-control";
export { Textarea } from "./primitives/textarea";
export { Checkbox } from "./primitives/checkbox";
export { ClampedText } from "./primitives/clamped-text";
export { HollowCheck } from "./primitives/hollow-check";
export { Radio, RadioGroup } from "./primitives/radio";
export { Select, NativeSelect, type SelectOption } from "./primitives/select";
export { ChipPicker, type ChipPickerProps } from "./primitives/chip-picker";
export { MediaOverlay, type MediaOverlayProps } from "./primitives/media-overlay";
export { DeviceFrame, DeviceFrames, type DeviceFrameKind, PhoneStage, PlayMark, ThumbSlot } from "./patterns/device-frame";
export { ChoiceChips, type ChoiceChip, type ChoiceChipsProps } from "./primitives/choice-chips";
export { IconButton } from "./primitives/icon-button";
export { Badge, type BadgeProps } from "./primitives/badge";
export { Divider } from "./primitives/divider";
export { Banner } from "./primitives/banner";
export { Tooltip, TooltipProvider } from "./primitives/tooltip";
export { Popover } from "./primitives/popover";
export { ConfirmDialog } from "./primitives/confirm-dialog";
export { Tabs, type TabItem } from "./primitives/tabs";
export { ScreenTabs } from "./patterns/screen-tabs";
export { PageContainer } from "./patterns/page-container";
export { Pagination } from "./primitives/pagination";
export { Disclosure } from "./primitives/disclosure";
export { Dialog } from "./primitives/dialog";
export { ResizablePanelGroup, ResizablePanel, ResizableHandle, useRememberedSplit } from "./primitives/resizable";
export { Table, THead, TBody, TR, TH, TD, SortableTH, useReactTable, getCoreRowModel, type ColumnDef, type SortingState } from "./primitives/table";
export { HelpButton } from "./primitives/help-button";

export { KanbanCard } from "./patterns/kanban-card";
export { KanbanBoard } from "./patterns/kanban-board";
export { KanbanColumn } from "./patterns/kanban-column";
export { NavRail, isNavGroup, type NavEntry, type NavItem, type NavItemGroup } from "./patterns/nav-rail";
export { RailButton } from "./patterns/rail-button";
export { fixedHeight } from "./patterns/fixed-height";
export { BottomTabBar, type BottomTabItem } from "./patterns/bottom-tab-bar";
export { CommandPalette, PaletteGroup, PaletteItem, type Command } from "./patterns/command-palette";
export { PageCommandsProvider, usePageCommands, usePageCommandList, usePageCommandsOpener, usePaletteSearch } from "./patterns/page-commands";
// the disclosure kit (REQ-11 BC-22): a screen's face is a name, a status and one next action; the rest opens on demand
export { ExpandRows, ExpandRow } from "./patterns/expand-row";
export { DetailDrawer } from "./patterns/detail-drawer";
export { DrawerFold } from "./patterns/drawer-fold";
export { StatusChip } from "./patterns/status-chip";
export { CountSection } from "./patterns/count-section";
export { NextAction } from "./patterns/next-action";
export { PinnedTabBar } from "./patterns/pinned-tab-bar";
export { NotificationsMenu, type NotificationItem, type NotificationAction, type NotificationGroupMember } from "./patterns/notifications-menu";
export { StreamingText } from "./patterns/streaming-text";
export { SlideOver } from "./patterns/slide-over";
export { BarChartFigure, type BarChartFigureProps, type BarRow, type BarSeries, ChartLegend, ChartPart, MeasuredChart, ReaderTable, TipBox } from "./patterns/bar-chart";
export { type BandFigure, OverviewBand, Ring, type ShareRow, ShareBars } from "./patterns/overview-band";
export { averageText, type Caps, type DayCount, dayCountsOf, dayLabel, dayTick, pairCaps, peakCaps, readerDays, readerZone, shareOf, stackCaps, stateFlowOf, toneFill } from "./chart-model";
export { Menu, type MenuItem } from "./patterns/menu";
export { CONTENTS_LABEL, ContentsList, ContentsMenu, useContentsIn, useCurrentAnchor, type ContentsItem } from "./patterns/page-contents";
export { HoverCard, useHoverCard } from "./patterns/hover-card";
export { AcceptStep } from "./patterns/accept-step";
export { Markdown } from "./patterns/markdown";
export { BodyView } from "./patterns/body-view";
export { PreviewPane } from "./patterns/preview-pane";
export { VerdictEvidence, type VerdictEvidenceFile } from "./patterns/verdict-evidence";
export { HtmlArtifact } from "./patterns/html-artifact";
export { ForgeMascot } from "./patterns/forge-mascot";
export { ProjectLoader } from "./patterns/mascot-loaders";

export { BoardRowSkeleton, KanbanColumnSkeleton, SessionRowSkeleton, ProjectCardSkeleton } from "./skeletons";

export { ToneBadge, StatusBadge, EnumBadge } from "./primitives/enum-badge";
export { LEGEND, statusReading, enumLabel, sentenceCase, type LegendTone, type StatusFamily } from "./vocabulary";
export { WhoMark, PersonChip, ActorChip } from "./patterns/person-chip";
export { WaitingOn, WaitBanner, bannerColours, type WaitingOnView, type BannerTone } from "./patterns/waiting-on";
export { GroupedList, useGroupFold, visibleRows, standingGroups, sortGroupsBy, type ListGroup, type ListRowView } from "./patterns/grouped-list";
export { ListSearch } from "./patterns/list-search";
export { FilterChip } from "./patterns/filter-chip";
export { SignalsStrip, Signal } from "./patterns/signals-strip";
export { NotAvailable } from "./patterns/not-available";
export { PeekPanel, PeekHead, PeekExcerpt, usePeek, usePeekKeys, useOpenFullPage, type FullPage, type PeekState } from "./patterns/peek-panel";
export { DetailHeader, DetailMobileTitle, rememberListOrigin, useListOrigin } from "./patterns/detail-header";
export {
  FactsRail, FactsGroup, Fact, FactsEmpty, CoverageBar, MarkStrip, StepBar,
  type CoverageSegment, type MarkView, type StepView,
} from "./patterns/facts-rail";
export { DetailLeadEnd, DetailTabs, DetailLayout, DetailPane, FieldLabel, useUrlTab, ViewHeading } from "./patterns/detail-tabs";
export { ViewModeSwitcher, useViewMode, type ViewMode } from "./patterns/view-mode-switcher";
export { ListToolbar, ListLayout, ToolbarSelect } from "./patterns/list-page";
export {
  TIMELINE_GROUP_STICKY,
  TimelineFrame,
  TimelineGlyph,
  TimelineHead,
  TimelineLegend,
  MARK_GAP,
  MARK_STEP,
  TRACK_FLOOR_PX,
  type MarkSpot,
  spreadMarks,
  axisTicks,
  useLaidOutWidth,
  TimelineMark,
  type TimelineMarkShape,
  TimelineRow,
  type TimelineRun,
  TimelineRunSwatch,
  TimelineTrack,
} from "./patterns/timeline";
export { GROUP_ROW_INDENT, GroupHeader } from "./patterns/group-header";
export { Section, PropertyList, Property } from "./patterns/section";
export { RowList, RowItem, type RowItemProps } from "./patterns/row-list";
export { StatRow, StatCell } from "./patterns/stat-row";
export { SettingsGroup, SettingRow, FormActions } from "./patterns/settings-form";
export { useUrlChoice, useUrlFlags, useUrlParams } from "./hooks/use-url-params";
export { useIdSet } from "./hooks/use-id-set";
export { useListPage, type ListPageSpec, type ListPageState } from "./hooks/use-list-page";
export { RECORD_VIEWS, RecordViewSwitch, type RecordView, useRecordView, useRecordViewCommands } from "./patterns/record-view";
export { pageShown, useReportShown, useShownKeys } from "./hooks/use-page-shown";
export { highlightOnPage, highlightStore, useHighlight, type HighlightState } from "./hooks/use-highlight";

export { useDebounced } from "./hooks/use-debounced";
export { useElapsed } from "./hooks/use-elapsed";
export { useNow } from "./hooks/use-now";
export { useMediaQuery } from "./hooks/use-media-query";
export { useBrowserValue } from "./hooks/use-browser-value";
export { focusOnMount } from "./hooks/focus-on-mount";
export { keyedByContent, keyedNodes, keyedRows } from "./keyed";
export { useListKeys, type ListKeys } from "./hooks/use-list-keys";

export {
  ListPage, DetailPage, SettingsPage, BoardPage, ReportPage,
  type ListPageProps, type DetailPageProps, type SettingsPageProps, type BoardPageProps, type ReportPageProps,
} from "./templates/page-templates";

// Library parts features compose as their docs show, reached only through the design layer
export { Combobox } from "@base-ui/react/combobox";
export { ChartContainer, type ChartConfig } from "@/components/ui/chart";
