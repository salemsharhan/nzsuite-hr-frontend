import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Download,
  IdCard,
  ImagePlus,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Wand2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, cn } from '../components/common/UIComponents';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Checkbox } from '../components/ui/checkbox';
import { Slider } from '../components/ui/slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import ProtectedRoute from '../components/ProtectedRoute';
import { employeeService, type Employee } from '../services/employeeService';
import { DEFAULT_ADJUST, ID_CARD_TEMPLATES, type IdCardTemplate, type PhotoAdjust } from '../lib/idCards/templates';
import {
  buildIdCardsPdf,
  downloadPdf,
  renderCardToCanvas,
  type CardPhoto,
  type PdfLayout,
} from '../lib/idCards/cardRenderer';
import { fetchImageBlob, preparePhoto } from '../lib/idCards/photoProcessing';

type CardStatus = 'queued' | 'processing' | 'ready' | 'no-photo' | 'error';

interface CardItem {
  id: string;
  employeeId?: string;
  name: string;
  subtitle: string;
  /** Original photo, or a URL to fetch it from. */
  source?: Blob | null;
  sourceUrl?: string | null;
  removeBackground: boolean;
  status: CardStatus;
  /** Identifies the processing job that currently owns this card. */
  jobToken?: string;
  progress?: string;
  error?: string;
  photo?: CardPhoto | null;
  adjust: PhotoAdjust;
}

const uid = () => Math.random().toString(36).slice(2, 10);

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function employeeCardName(e: Employee) {
  const ar = [e.arabicFirstName, e.arabicMiddleName, e.arabicLastName].filter(Boolean).join(' ').trim();
  if (ar) return ar;
  return [e.firstName, e.middleName, e.lastName].filter(Boolean).join(' ').trim();
}

function employeeEnglishName(e: Employee) {
  return [e.firstName, e.lastName].filter(Boolean).join(' ').trim();
}

function employeeAvatar(e: Employee): string | undefined {
  return (e as any).avatar_url || undefined;
}

// ---------------------------------------------------------------------------
// Card preview canvas
// ---------------------------------------------------------------------------

function CardCanvas({
  tpl,
  card,
  width,
  className,
  onDrag,
}: {
  tpl: IdCardTemplate;
  card: CardItem;
  width: number;
  className?: string;
  onDrag?: (dx: number, dy: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      if (cancelled || !ref.current) return;
      renderCardToCanvas(ref.current, tpl, card, width).catch((e) => {
        if (!cancelled) console.error('ID card preview failed', e);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [tpl, card.name, card.subtitle, card.photo, card.adjust, width]);

  const ptPerPx = tpl.width / width;
  return (
    <canvas
      ref={ref}
      className={cn('block rounded-xl shadow-lg ring-1 ring-black/10 bg-neutral-200', onDrag && card.photo && 'cursor-move touch-none', className)}
      style={{ width, height: (width * tpl.height) / tpl.width }}
      onPointerDown={(e) => {
        if (!onDrag || !card.photo) return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        if (!drag.current || !onDrag) return;
        const dx = (e.clientX - drag.current.x) * ptPerPx;
        const dy = (e.clientY - drag.current.y) * ptPerPx;
        drag.current = { x: e.clientX, y: e.clientY };
        onDrag(dx, dy);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    />
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function IdCardsGenerator() {
  const { t } = useTranslation();
  const [templateId, setTemplateId] = useState(ID_CARD_TEMPLATES[0].id);
  const tpl = ID_CARD_TEMPLATES.find((x) => x.id === templateId) ?? ID_CARD_TEMPLATES[0];

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedEmployees, setSelectedEmployees] = useState<Set<string>>(new Set());

  const [cards, setCards] = useState<CardItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const [manualName, setManualName] = useState('');
  const [manualSubtitle, setManualSubtitle] = useState('');
  const [manualPhoto, setManualPhoto] = useState<File | null>(null);
  const [manualRemoveBg, setManualRemoveBg] = useState(true);
  const manualFileRef = useRef<HTMLInputElement>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);

  const [layout, setLayout] = useState<PdfLayout>('card');
  const [exporting, setExporting] = useState<string | null>(null);

  useEffect(() => {
    employeeService
      .getAll()
      .then((list) => setEmployees(list))
      .catch(() => toast.error(t('idCards.loadEmployeesFailed', { defaultValue: 'Could not load employees' })))
      .finally(() => setLoadingEmployees(false));
  }, [t]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((e) =>
      [employeeCardName(e), employeeEnglishName(e), e.employeeId, e.department, e.position]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [employees, search]);

  const updateCard = useCallback((id: string, patch: Partial<CardItem> | ((c: CardItem) => Partial<CardItem>)) => {
    setCards((list) => list.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)));
  }, []);

  // ---- Photo processing queue (one at a time keeps memory and CPU in check) ----
  // The running job: a job that hangs or is superseded can never block the queue,
  // and its late result is ignored (only the card's current job may update it).
  const jobRef = useRef<{ cardId: string; token: string } | null>(null);
  useEffect(() => {
    const running = jobRef.current;
    if (running) {
      const owner = cards.find((c) => c.id === running.cardId);
      // Still busy with a card that exists and is processing this job: wait.
      if (owner && owner.status === 'processing' && owner.jobToken === running.token) return;
      jobRef.current = null; // card removed / re-queued: release the queue
    }
    const next = cards.find((c) => c.status === 'queued');
    if (!next) return;
    const token = uid();
    jobRef.current = { cardId: next.id, token };
    updateCard(next.id, { status: 'processing', progress: 'preparing', error: undefined, jobToken: token });

    // Only apply updates while this is still the card's current job.
    const updateIfCurrent = (patch: Partial<CardItem> | ((c: CardItem) => Partial<CardItem>)) =>
      updateCard(next.id, (c) => (c.jobToken === token ? (typeof patch === 'function' ? patch(c) : patch) : {}));

    (async () => {
      try {
        await withTimeout(
          (async () => {
            let source = next.source ?? null;
            if (!source && next.sourceUrl) {
              source = await withTimeout(fetchImageBlob(next.sourceUrl), 30_000, 'Downloading the photo timed out');
              updateIfCurrent({ source });
            }
            if (!source) {
              updateIfCurrent({ status: 'no-photo', progress: undefined, photo: null });
              return;
            }
            const photo = await preparePhoto(source, {
              removeBackground: next.removeBackground,
              onProgress: (step, ratio) =>
                updateIfCurrent({ progress: ratio !== undefined ? `${step}:${Math.round(ratio * 100)}` : step }),
            });
            updateIfCurrent((c) => {
              c.photo?.bitmap.close();
              return { status: 'ready', progress: undefined, photo };
            });
          })(),
          200_000,
          'Processing the photo took too long. Retry, or upload the photo manually.',
        );
      } catch (e: any) {
        console.error('ID card photo processing failed', e);
        updateIfCurrent({ status: 'error', progress: undefined, error: e?.message || String(e) });
      } finally {
        if (jobRef.current?.token === token) jobRef.current = null;
        // Trigger the effect again for the next queued card.
        setCards((list) => [...list]);
      }
    })();
  }, [cards, updateCard]);

  const activeCard = cards.find((c) => c.id === activeId) ?? null;
  const busy = cards.some((c) => c.status === 'queued' || c.status === 'processing');

  // ---- Adding cards ----
  const addEmployees = () => {
    const chosen = employees.filter((e) => selectedEmployees.has(e.id));
    if (!chosen.length) return;
    const newCards: CardItem[] = chosen.map((e) => {
      const url = employeeAvatar(e);
      return {
        id: uid(),
        employeeId: e.id,
        name: employeeCardName(e),
        subtitle: e.department || e.position || '',
        sourceUrl: url ?? null,
        removeBackground: true,
        status: url ? 'queued' : 'no-photo',
        adjust: { ...DEFAULT_ADJUST },
      };
    });
    setCards((list) => [...list, ...newCards]);
    setActiveId(newCards[0].id);
    setSelectedEmployees(new Set());
    const missing = newCards.filter((c) => c.status === 'no-photo').length;
    if (missing) {
      toast.warning(
        t('idCards.missingPhotos', {
          count: missing,
          defaultValue: '{{count}} employee(s) have no photo — upload one in the card editor.',
        }),
      );
    }
  };

  const addManual = () => {
    if (!manualName.trim()) {
      toast.error(t('idCards.nameRequired', { defaultValue: 'Enter a name' }));
      return;
    }
    const card: CardItem = {
      id: uid(),
      name: manualName.trim(),
      subtitle: manualSubtitle.trim(),
      source: manualPhoto,
      removeBackground: manualRemoveBg,
      status: manualPhoto ? 'queued' : 'no-photo',
      adjust: { ...DEFAULT_ADJUST },
    };
    setCards((list) => [...list, card]);
    setActiveId(card.id);
    setManualName('');
    setManualSubtitle('');
    setManualPhoto(null);
    if (manualFileRef.current) manualFileRef.current.value = '';
  };

  const removeCard = (id: string) => {
    setCards((list) => {
      list.find((c) => c.id === id)?.photo?.bitmap.close();
      return list.filter((c) => c.id !== id);
    });
    if (activeId === id) setActiveId(null);
  };

  const replacePhoto = (file: File) => {
    if (!activeCard) return;
    updateCard(activeCard.id, { source: file, sourceUrl: null, status: 'queued', adjust: { ...DEFAULT_ADJUST } });
  };

  const reprocess = (removeBackground: boolean) => {
    if (!activeCard) return;
    const hasSource = !!(activeCard.source || activeCard.sourceUrl);
    updateCard(activeCard.id, { removeBackground, status: hasSource ? 'queued' : activeCard.status });
  };

  const setAdjust = (patch: Partial<PhotoAdjust>) => {
    if (!activeCard) return;
    updateCard(activeCard.id, (c) => ({ adjust: { ...c.adjust, ...patch } }));
  };

  // ---- Export ----
  const exportCards = async (list: CardItem[]) => {
    if (!list.length) return;
    setExporting(t('idCards.exporting', { defaultValue: 'Generating PDF…' }));
    try {
      const bytes = await buildIdCardsPdf(
        tpl,
        list.map((c) => ({ name: c.name, subtitle: c.subtitle, photo: c.photo, adjust: c.adjust })),
        layout,
        (done, total) => setExporting(`${t('idCards.exporting', { defaultValue: 'Generating PDF…' })} ${done}/${total}`),
      );
      const stamp = new Date().toISOString().slice(0, 10);
      const base = list.length === 1 ? list[0].name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'id-card' : `id-cards-${list.length}`;
      downloadPdf(bytes, `${tpl.id}-${base}-${stamp}.pdf`);
      toast.success(t('idCards.exported', { defaultValue: 'PDF downloaded' }));
    } catch (e: any) {
      console.error('ID card export failed', e);
      toast.error(e?.message || t('idCards.exportFailed', { defaultValue: 'Could not generate the PDF' }));
    } finally {
      setExporting(null);
    }
  };

  const statusLabel = (c: CardItem) => {
    if (c.status === 'processing') {
      const [step, pct] = (c.progress || '').split(':');
      const label =
        step === 'downloading-model'
          ? t('idCards.downloadingModel', { defaultValue: 'Downloading AI model' })
          : step === 'loading-model'
            ? t('idCards.loadingModel', { defaultValue: 'Loading AI model' })
            : step === 'removing-background'
              ? t('idCards.removingBackground', { defaultValue: 'Removing background' })
              : step === 'finishing'
                ? t('idCards.finishing', { defaultValue: 'Finishing cut-out' })
                : t('idCards.processing', { defaultValue: 'Processing' });
      return pct ? `${label} ${pct}%` : label;
    }
    if (c.status === 'queued') return t('idCards.queued', { defaultValue: 'Waiting' });
    if (c.status === 'ready') return t('idCards.ready', { defaultValue: 'Ready' });
    if (c.status === 'no-photo') return t('idCards.noPhoto', { defaultValue: 'No photo' });
    return t('idCards.failed', { defaultValue: 'Failed' });
  };

  const statusVariant = (s: CardStatus) =>
    s === 'ready' ? 'success' : s === 'error' ? 'destructive' : s === 'no-photo' ? 'warning' : 'secondary';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="flex items-center gap-3 text-3xl font-bold font-heading">
            <IdCard className="h-8 w-8 text-primary" />
            {t('idCards.title', { defaultValue: 'ID Card Generator' })}
          </h1>
          <p className="mt-1 text-muted-foreground">
            {t('idCards.subtitle', {
              defaultValue: 'Pick employees or enter details manually, then download print-ready PDF cards.',
            })}
          </p>
        </div>
        <div className="w-full md:w-72">
          <label className="mb-1 block text-xs font-medium text-muted-foreground">
            {t('idCards.template', { defaultValue: 'Template' })}
          </label>
          <Select value={templateId} onValueChange={setTemplateId}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ID_CARD_TEMPLATES.map((x) => (
                <SelectItem key={x.id} value={x.id}>
                  {x.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        {/* ---------------- Left: sources + card list ---------------- */}
        <div className="space-y-6">
          <Card>
            <CardContent className="pt-6">
              <Tabs defaultValue="employees" className="space-y-4">
                <TabsList className="grid w-full grid-cols-2 rounded-lg bg-muted p-1">
                  <TabsTrigger
                    value="employees"
                    className="rounded-md px-3 py-1.5 text-sm font-medium data-[state=active]:bg-background data-[state=active]:shadow"
                  >
                    {t('idCards.fromEmployees', { defaultValue: 'From employees' })}
                  </TabsTrigger>
                  <TabsTrigger
                    value="manual"
                    className="rounded-md px-3 py-1.5 text-sm font-medium data-[state=active]:bg-background data-[state=active]:shadow"
                  >
                    {t('idCards.manual', { defaultValue: 'Manual entry' })}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="employees" className="space-y-3">
                  <div className="relative">
                    <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t('idCards.searchEmployees', { defaultValue: 'Search by name, ID or department' })}
                      className="ps-9"
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={
                          filteredEmployees.length > 0 && filteredEmployees.every((e) => selectedEmployees.has(e.id))
                        }
                        onCheckedChange={(v) =>
                          setSelectedEmployees((prev) => {
                            const next = new Set(prev);
                            filteredEmployees.forEach((e) => (v ? next.add(e.id) : next.delete(e.id)));
                            return next;
                          })
                        }
                      />
                      {t('idCards.selectAll', { defaultValue: 'Select all' })}
                    </label>
                    <span>
                      {t('idCards.selectedCount', {
                        count: selectedEmployees.size,
                        defaultValue: '{{count}} selected',
                      })}
                    </span>
                  </div>
                  <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-border p-1">
                    {loadingEmployees ? (
                      <div className="flex items-center justify-center py-10 text-muted-foreground">
                        <Loader2 className="h-5 w-5 animate-spin" />
                      </div>
                    ) : filteredEmployees.length === 0 ? (
                      <p className="py-8 text-center text-sm text-muted-foreground">
                        {t('idCards.noEmployees', { defaultValue: 'No employees found' })}
                      </p>
                    ) : (
                      filteredEmployees.map((e) => {
                        const avatar = employeeAvatar(e);
                        const checked = selectedEmployees.has(e.id);
                        return (
                          <label
                            key={e.id}
                            className={cn(
                              'flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-accent',
                              checked && 'bg-primary/5',
                            )}
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(v) =>
                                setSelectedEmployees((prev) => {
                                  const next = new Set(prev);
                                  v ? next.add(e.id) : next.delete(e.id);
                                  return next;
                                })
                              }
                            />
                            {avatar ? (
                              <img src={avatar} alt="" className="h-9 w-9 rounded-full object-cover" />
                            ) : (
                              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                                {(e.firstName?.[0] || '?').toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium" dir="auto">
                                {employeeCardName(e)}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {[e.employeeId, e.department].filter(Boolean).join(' · ')}
                              </p>
                            </div>
                            {!avatar && (
                              <Badge variant="warning" className="shrink-0">
                                {t('idCards.noPhoto', { defaultValue: 'No photo' })}
                              </Badge>
                            )}
                          </label>
                        );
                      })
                    )}
                  </div>
                  <Button className="w-full gap-2" onClick={addEmployees} disabled={selectedEmployees.size === 0}>
                    <UserPlus className="h-4 w-4" />
                    {t('idCards.addSelected', { count: selectedEmployees.size, defaultValue: 'Create {{count}} card(s)' })}
                  </Button>
                </TabsContent>

                <TabsContent value="manual" className="space-y-3">
                  <div>
                    <label className="mb-1 block text-sm font-medium">
                      {t('idCards.name', { defaultValue: 'Name' })}
                    </label>
                    <Input dir="auto" value={manualName} onChange={(e) => setManualName(e.target.value)} />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium">
                      {t('idCards.jobLine', { defaultValue: 'Job title / department' })}
                    </label>
                    <Input dir="auto" value={manualSubtitle} onChange={(e) => setManualSubtitle(e.target.value)} />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium">{t('idCards.photo', { defaultValue: 'Photo' })}</label>
                    <input
                      ref={manualFileRef}
                      type="file"
                      accept="image/*"
                      className="block w-full text-sm file:me-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary"
                      onChange={(e) => setManualPhoto(e.target.files?.[0] ?? null)}
                    />
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox checked={manualRemoveBg} onCheckedChange={(v) => setManualRemoveBg(!!v)} />
                    {t('idCards.removeBg', { defaultValue: 'Remove photo background automatically' })}
                  </label>
                  <Button className="w-full gap-2" onClick={addManual}>
                    <UserPlus className="h-4 w-4" />
                    {t('idCards.addCard', { defaultValue: 'Add card' })}
                  </Button>
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-lg">
                {t('idCards.cards', { defaultValue: 'Cards' })} ({cards.length})
              </CardTitle>
              {cards.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    cards.forEach((c) => c.photo?.bitmap.close());
                    setCards([]);
                    setActiveId(null);
                  }}
                >
                  {t('idCards.clearAll', { defaultValue: 'Clear all' })}
                </Button>
              )}
            </CardHeader>
            <CardContent>
              {cards.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t('idCards.emptyCards', { defaultValue: 'No cards yet. Add employees or enter details manually.' })}
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-3 2xl:grid-cols-4">
                  {cards.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setActiveId(c.id)}
                      className={cn(
                        'group relative flex flex-col items-center gap-2 rounded-xl border p-2 text-start transition-colors',
                        c.id === activeId ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent',
                      )}
                    >
                      <CardCanvas tpl={tpl} card={c} width={96} className="shadow-sm" />
                      <span className="w-full truncate text-center text-xs font-medium" dir="auto">
                        {c.name}
                      </span>
                      <Badge variant={statusVariant(c.status)} className="max-w-full truncate text-[10px]">
                        {(c.status === 'processing' || c.status === 'queued') && (
                          <Loader2 className="me-1 h-3 w-3 animate-spin" />
                        )}
                        {statusLabel(c)}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* ---------------- Right: editor + export ---------------- */}
        <div className="space-y-6 xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardContent className="pt-6">
              {!activeCard ? (
                <div className="flex flex-col items-center gap-4 py-6 text-center">
                  <CardCanvas
                    tpl={tpl}
                    card={{ id: 'sample', name: t('idCards.sampleName', { defaultValue: 'Employee name' }), subtitle: t('idCards.sampleRole', { defaultValue: 'Department' }), removeBackground: true, status: 'no-photo', adjust: DEFAULT_ADJUST }}
                    width={240}
                  />
                  <p className="max-w-sm text-sm text-muted-foreground">
                    {t('idCards.selectToEdit', { defaultValue: 'Select a card to edit its text and photo position.' })}
                  </p>
                </div>
              ) : (
                <div className="grid gap-6 md:grid-cols-[auto_minmax(0,1fr)]">
                  <div className="flex flex-col items-center gap-2">
                    <div className="relative">
                      <CardCanvas
                        tpl={tpl}
                        card={activeCard}
                        width={260}
                        onDrag={(dx, dy) =>
                          updateCard(activeCard.id, (c) => ({ adjust: { ...c.adjust, dx: c.adjust.dx + dx, dy: c.adjust.dy + dy } }))
                        }
                      />
                      {(activeCard.status === 'processing' || activeCard.status === 'queued') && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/45 text-sm font-medium text-white">
                          <Loader2 className="h-6 w-6 animate-spin" />
                          {statusLabel(activeCard)}
                        </div>
                      )}
                    </div>
                    {activeCard.photo && (
                      <p className="text-xs text-muted-foreground">
                        {t('idCards.dragHint', { defaultValue: 'Drag the photo to reposition it' })}
                      </p>
                    )}
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="mb-1 block text-sm font-medium">{t('idCards.name', { defaultValue: 'Name' })}</label>
                      <Input dir="auto" value={activeCard.name} onChange={(e) => updateCard(activeCard.id, { name: e.target.value })} />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium">
                        {t('idCards.jobLine', { defaultValue: 'Job title / department' })}
                      </label>
                      <Input
                        dir="auto"
                        value={activeCard.subtitle}
                        onChange={(e) => updateCard(activeCard.id, { subtitle: e.target.value })}
                      />
                    </div>

                    <div className="space-y-2 rounded-lg border border-border p-3">
                      <div className="flex flex-wrap gap-2">
                        <input
                          ref={replaceFileRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) replacePhoto(f);
                            e.target.value = '';
                          }}
                        />
                        <Button variant="outline" size="sm" className="gap-2" onClick={() => replaceFileRef.current?.click()}>
                          <ImagePlus className="h-4 w-4" />
                          {activeCard.photo || activeCard.sourceUrl
                            ? t('idCards.replacePhoto', { defaultValue: 'Replace photo' })
                            : t('idCards.uploadPhoto', { defaultValue: 'Upload photo' })}
                        </Button>
                        {(activeCard.source || activeCard.sourceUrl) && activeCard.status === 'error' && (
                          <Button variant="outline" size="sm" className="gap-2" onClick={() => reprocess(activeCard.removeBackground)}>
                            <RotateCcw className="h-4 w-4" />
                            {t('idCards.retry', { defaultValue: 'Retry' })}
                          </Button>
                        )}
                      </div>
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={activeCard.removeBackground}
                          disabled={activeCard.status === 'processing'}
                          onCheckedChange={(v) => reprocess(!!v)}
                        />
                        <Wand2 className="h-4 w-4 text-primary" />
                        {t('idCards.removeBg', { defaultValue: 'Remove photo background automatically' })}
                      </label>
                      {activeCard.status === 'error' && (
                        <p className="text-xs text-destructive">
                          {t('idCards.photoError', {
                            defaultValue: 'The photo could not be processed. Upload it manually or retry.',
                          })}{' '}
                          ({activeCard.error})
                        </p>
                      )}
                    </div>

                    {activeCard.photo && (
                      <div className="space-y-4">
                        <SliderRow
                          label={t('idCards.size', { defaultValue: 'Photo size' })}
                          value={activeCard.adjust.zoom}
                          min={0.5}
                          max={2}
                          step={0.01}
                          display={`${Math.round(activeCard.adjust.zoom * 100)}%`}
                          onChange={(v) => setAdjust({ zoom: v })}
                        />
                        <SliderRow
                          label={t('idCards.horizontal', { defaultValue: 'Horizontal' })}
                          value={activeCard.adjust.dx}
                          min={-80}
                          max={80}
                          step={0.5}
                          display={activeCard.adjust.dx.toFixed(0)}
                          onChange={(v) => setAdjust({ dx: v })}
                        />
                        <SliderRow
                          label={t('idCards.vertical', { defaultValue: 'Vertical' })}
                          value={activeCard.adjust.dy}
                          min={-80}
                          max={120}
                          step={0.5}
                          display={activeCard.adjust.dy.toFixed(0)}
                          onChange={(v) => setAdjust({ dy: v })}
                        />
                        <Button variant="ghost" size="sm" className="gap-2" onClick={() => setAdjust({ ...DEFAULT_ADJUST })}>
                          <RotateCcw className="h-4 w-4" />
                          {t('idCards.resetPosition', { defaultValue: 'Reset position' })}
                        </Button>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                      <Button
                        variant="outline"
                        className="gap-2"
                        disabled={!!exporting || activeCard.status === 'processing' || activeCard.status === 'queued'}
                        onClick={() => exportCards([activeCard])}
                      >
                        <Download className="h-4 w-4" />
                        {t('idCards.downloadThis', { defaultValue: 'Download this card' })}
                      </Button>
                      <Button variant="ghost" className="gap-2 text-destructive" onClick={() => removeCard(activeCard.id)}>
                        <Trash2 className="h-4 w-4" />
                        {t('idCards.remove', { defaultValue: 'Remove' })}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-4 pt-6">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    {t('idCards.pdfLayout', { defaultValue: 'PDF layout' })}
                  </label>
                  <Select value={layout} onValueChange={(v) => setLayout(v as PdfLayout)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="card">
                        {t('idCards.layoutCard', { defaultValue: 'One card per page (card printer)' })}
                      </SelectItem>
                      <SelectItem value="a4">
                        {t('idCards.layoutA4', { defaultValue: 'A4 sheet, 9 cards with crop marks' })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  size="lg"
                  className="gap-2"
                  disabled={cards.length === 0 || busy || !!exporting}
                  onClick={() => exportCards(cards)}
                >
                  {exporting ? <Loader2 className="h-5 w-5 animate-spin" /> : <Download className="h-5 w-5" />}
                  {exporting ?? t('idCards.generateAll', { count: cards.length, defaultValue: 'Generate PDF ({{count}})' })}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {busy
                  ? t('idCards.waitProcessing', { defaultValue: 'Wait until all photos are processed.' })
                  : t('idCards.qualityNote', {
                      defaultValue:
                        'Template artwork and text are exported as vectors; photos are embedded at full resolution.',
                    })}
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted-foreground">{display}</span>
      </div>
      <Slider value={[value]} min={min} max={max} step={step} onValueChange={([v]) => onChange(v)} />
    </div>
  );
}

export default function IdCardsPage() {
  return (
    <ProtectedRoute requiredRole="super_admin">
      <IdCardsGenerator />
    </ProtectedRoute>
  );
}
