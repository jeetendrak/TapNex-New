import React, { useMemo, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Image as ImageIcon,
  Info,
  Italic,
  Move,
  Plus,
  QrCode,
  Sparkles,
  Trash2,
  Underline,
  Upload,
  Wifi,
  X,
  ArrowUpToLine,
  ArrowDownToLine,
  AlignVerticalJustifyCenter,
} from 'lucide-react';
import { CardCanvasPreview, type CardCanvasTarget } from './CardCanvasPreview';
import { ColorPaletteField } from './ColorPaletteField';
import {
  alignTargetsOnSide,
  applyTargetPositionsOnSide,
  computeActualSizeMmFromPx,
  computeSnapAndGuidelines,
  isSameTarget,
  type AlignAction,
} from '../lib/cardLayout';
import { compressImageFileToDataUrl, readImageFileWithDimensions } from '../lib/qrArtwork';
import {
  mergePricingModes,
  mergePricingTiers,
  resolveCardPricing,
} from '../lib/pricing';
import {
  filterTemplateFieldOptions,
  type TemplateFieldOption,
} from '../lib/cardProfileSync';
import type {
  CardPricingModeOption,
  CardPricingTierOption,
  CardSideDesign,
  CardTemplateRecord,
  CardTextElement,
  PersonalInformation,
  ProfileType,
} from '../types';

const TEMPLATE_FONTS = [
  { label: 'Plus Jakarta Sans (Brand)', value: 'Plus Jakarta Sans' },
  { label: 'DM Sans (Brand)', value: 'DM Sans' },
  { label: 'JetBrains Mono (Code)', value: 'JetBrains Mono' },
  { label: 'Arial (System Sans)', value: 'Arial, sans-serif' },
  { label: 'Helvetica (System Sans)', value: 'Helvetica, sans-serif' },
  { label: 'Verdana (System Sans)', value: 'Verdana, sans-serif' },
  { label: 'Georgia (System Serif)', value: 'Georgia, serif' },
  { label: 'Times New Roman (System Serif)', value: 'Times New Roman, serif' },
  { label: 'Courier New (System Mono)', value: 'Courier New, monospace' },
];

const SAMPLE_PREVIEW_PERSONA: Partial<PersonalInformation> = {
  fullName: 'Your Name',
  jobTitle: 'Your Designation',
  companyName: 'Your Company Name',
  businessCategory: 'Your Business Category',
  shortBio: 'Your Short Bio',
  mobile: 'Your Number',
  whatsapp: 'Your WhatsApp Number',
  email: 'Your Email ID',
  website: 'Your Website',
  city: 'Your City',
  state: 'State',
};

interface TemplateVisualEditorModalProps {
  initialTemplate: CardTemplateRecord;
  isNew: boolean;
  onClose: () => void;
  onSave: (cleaned: CardTemplateRecord) => Promise<void>;
  canManagePricingCatalog?: boolean;
  pricingTiers?: CardPricingTierOption[];
  pricingModes?: CardPricingModeOption[];
  onSavePricingCatalog?: (next: {
    tiers: CardPricingTierOption[];
    modes: CardPricingModeOption[];
  }) => Promise<void>;
}

export const TemplateVisualEditorModal: React.FC<TemplateVisualEditorModalProps> = ({
  initialTemplate,
  isNew,
  onClose,
  onSave,
  canManagePricingCatalog = false,
  pricingTiers: propPricingTiers,
  pricingModes: propPricingModes,
  onSavePricingCatalog,
}) => {
  const [tierOptions, setTierOptions] = useState<CardPricingTierOption[]>(() =>
    mergePricingTiers(propPricingTiers)
  );
  const [modeOptions, setModeOptions] = useState<CardPricingModeOption[]>(() =>
    mergePricingModes(propPricingModes)
  );
  const [draft, setDraft] = useState<CardTemplateRecord>(() => {
    const copy: CardTemplateRecord = JSON.parse(JSON.stringify(initialTemplate));
    const resolved = resolveCardPricing(copy, 'qr_only', mergePricingTiers(propPricingTiers));
    if ((copy.pricingMode || resolved.pricingMode) === 'card_tiers') {
      copy.qrOnlyPriceInr = resolved.qrOnlyPriceInr;
      copy.qrSmartPriceInr = resolved.qrSmartPriceInr;
      copy.priceInr = resolved.qrOnlyPriceInr;
      copy.designTier = resolved.designTierId;
      copy.designTierLabel = copy.designTierLabel || resolved.designTierLabel;
    }
    copy.pricingMode = copy.pricingMode || resolved.pricingMode;
    copy.pricingModeLabel = copy.pricingModeLabel || resolved.pricingModeLabel;
    return copy;
  });
  const [activeSide, setActiveSide] = useState<'front' | 'back'>('front');
  const [previewOrientation, setPreviewOrientation] = useState<'landscape' | 'vertical'>('landscape');
  const [inspectorTab, setInspectorTab] = useState<'background' | 'text' | 'media' | 'details'>('background');
  const [selectedTargets, setSelectedTargets] = useState<CardCanvasTarget[]>([]);
  const [guidelines, setGuidelines] = useState<{ vertical: number[]; horizontal: number[] }>({
    vertical: [],
    horizontal: [],
  });
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // SuperAdmin Pricing Tier & Pricing Mode inline manager state
  const [showTierManager, setShowTierManager] = useState(false);
  const [newTierLabel, setNewTierLabel] = useState('');
  const [newTierQrPrice, setNewTierQrPrice] = useState(699);
  const [newTierSmartPrice, setNewTierSmartPrice] = useState(1699);
  const [showModeManager, setShowModeManager] = useState(false);
  const [newModeLabel, setNewModeLabel] = useState('');
  const [newModeKind, setNewModeKind] = useState<'card_tiers' | 'fixed_pack'>('card_tiers');
  const [savingCatalog, setSavingCatalog] = useState(false);

  const persistCatalog = async (
    nextTiers: CardPricingTierOption[],
    nextModes: CardPricingModeOption[]
  ) => {
    setTierOptions(nextTiers);
    setModeOptions(nextModes);
    if (!onSavePricingCatalog) return;
    setSavingCatalog(true);
    setErrorMsg('');
    try {
      await onSavePricingCatalog({ tiers: nextTiers, modes: nextModes });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save pricing catalog.');
    } finally {
      setSavingCatalog(false);
    }
  };

  const makeCatalogSlug = (label: string) =>
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || `opt-${Date.now().toString(36)}`;

  const handleAddTier = async () => {
    const cleanLabel = newTierLabel.trim().slice(0, 60);
    if (!cleanLabel) {
      setErrorMsg('Please enter a name for the new pricing tier.');
      return;
    }
    const baseId = makeCatalogSlug(cleanLabel);
    const id = tierOptions.some((t) => t.id === baseId)
      ? `${baseId.slice(0, 24)}-${Date.now().toString(36).slice(-4)}`
      : baseId;
    const nextTier: CardPricingTierOption = {
      id,
      label: cleanLabel,
      qrOnlyPriceInr: Math.max(0, Number(newTierQrPrice) || 0),
      qrSmartPriceInr: Math.max(0, Number(newTierSmartPrice) || 0),
    };
    const nextTiers = [...tierOptions, nextTier];
    setNewTierLabel('');
    setDraft((prev) => ({
      ...prev,
      designTier: nextTier.id,
      designTierLabel: nextTier.label,
      ...(prev.pricingMode !== 'fixed_pack'
        ? {
            qrOnlyPriceInr: nextTier.qrOnlyPriceInr,
            qrSmartPriceInr: nextTier.qrSmartPriceInr,
            priceInr: nextTier.qrOnlyPriceInr,
          }
        : {}),
    }));
    await persistCatalog(nextTiers, modeOptions);
  };

  const handleAddMode = async () => {
    const cleanLabel = newModeLabel.trim().slice(0, 60);
    if (!cleanLabel) {
      setErrorMsg('Please enter a name for the new pricing mode.');
      return;
    }
    const baseId = makeCatalogSlug(cleanLabel);
    const id = modeOptions.some((m) => m.id === baseId)
      ? `${baseId.slice(0, 24)}-${Date.now().toString(36).slice(-4)}`
      : baseId;
    const nextMode: CardPricingModeOption = {
      id,
      label: cleanLabel,
      kind: newModeKind,
    };
    const nextModes = [...modeOptions, nextMode];
    setNewModeLabel('');
    setDraft((prev) => ({
      ...prev,
      pricingMode: nextMode.kind,
      pricingModeLabel: nextMode.label,
    }));
    await persistCatalog(tierOptions, nextModes);
  };

  const livePricingPreview = useMemo(
    () => resolveCardPricing(draft, 'qr_only', tierOptions),
    [draft, tierOptions]
  );

  const selectedTarget = selectedTargets[0] || null;
  const setSelectedTarget = (t: CardCanvasTarget | null) => setSelectedTargets(t ? [t] : []);

  const currentSide: CardSideDesign = activeSide === 'front' ? draft.frontSpec : draft.backSpec;

  const setCurrentSide = (next: CardSideDesign) => {
    setDraft((prev) =>
      activeSide === 'front' ? { ...prev, frontSpec: next } : { ...prev, backSpec: next }
    );
  };

  const selectedEl = useMemo(
    () =>
      selectedTarget?.kind === 'text'
        ? currentSide.elements.find((el) => el.id === selectedTarget.id) || null
        : null,
    [selectedTarget, currentSide.elements]
  );

  const updateSelectedEl = (patch: Partial<CardTextElement>) => {
    if (!selectedEl) return;
    setCurrentSide({
      ...currentSide,
      elements: currentSide.elements.map((el) => (el.id === selectedEl.id ? { ...el, ...patch } : el)),
    });
  };

  const handleMoveItem = (target: CardCanvasTarget, rawX: number, rawY: number) => {
    const snap = computeSnapAndGuidelines({
      side: currentSide,
      movingTarget: target,
      candidateX: rawX,
      candidateY: rawY,
      orientation: previewOrientation,
    });
    const xPct = snap.snappedX;
    const yPct = snap.snappedY;
    setGuidelines({ vertical: snap.verticalGuides, horizontal: snap.horizontalGuides });

    if (target.kind === 'text') {
      setCurrentSide({
        ...currentSide,
        elements: currentSide.elements.map((el) => (el.id === target.id ? { ...el, xPct, yPct } : el)),
      });
    } else if (target.kind === 'shape') {
      setCurrentSide({
        ...currentSide,
        shapes: (currentSide.shapes || []).map((s) => (s.id === target.id ? { ...s, xPct, yPct } : s)),
      });
    } else if (target.kind === 'logo') {
      setCurrentSide({ ...currentSide, logoX: xPct, logoY: yPct });
    } else if (target.kind === 'avatar') {
      setCurrentSide({ ...currentSide, avatarX: xPct, avatarY: yPct });
    } else if (target.kind === 'qr') {
      setCurrentSide({ ...currentSide, qrSlotX: xPct, qrSlotY: yPct });
    } else if (target.kind === 'nfc') {
      setCurrentSide({ ...currentSide, nfcX: xPct, nfcY: yPct });
    }
  };

  const handleUpdateTextValue = (id: string, nextText: string) => {
    setCurrentSide({
      ...currentSide,
      elements: currentSide.elements.map((el) => (el.id === id ? { ...el, text: nextText } : el)),
    });
  };

  const handleAddTextOrToken = (text: string, fontSizePt = 9, bold = false) => {
    const id = `tpl_el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const yCandidates = [14, 24, 34, 44, 54, 64, 74, 82];
    const nextY =
      yCandidates.find((y) => !currentSide.elements.some((el) => Math.abs(el.yPct - y) < 8)) ??
      Math.min(82, 20 + (currentSide.elements.length % 5) * 8);
    const isLightBg = !currentSide.backgroundImageUrl && currentSide.backgroundColor.toLowerCase() === '#ffffff';
    const nextEl: CardTextElement = {
      id,
      text,
      xPct: 8,
      yPct: nextY,
      fontSizePt,
      fontFamily: 'Plus Jakarta Sans',
      fontWeight: bold ? 'bold' : 'normal',
      fontStyle: 'normal',
      textDecoration: 'none',
      color: isLightBg ? '#0B1D3A' : '#FFFFFF',
      align: 'left',
    };
    setCurrentSide({ ...currentSide, elements: [...currentSide.elements, nextEl] });
    setSelectedTarget({ kind: 'text', id });
    setInspectorTab('text');
  };

  const isFieldTokenPresent = (token: string) =>
    currentSide.elements.some((el) => (el.text || '').includes(token));

  const handleToggleFieldToken = (opt: TemplateFieldOption, checked: boolean) => {
    if (checked) {
      if (!isFieldTokenPresent(opt.token)) {
        handleAddTextOrToken(opt.token, opt.fontSizePt, Boolean(opt.bold));
      }
      return;
    }
    const remaining = currentSide.elements.filter((el) => !(el.text || '').includes(opt.token));
    setCurrentSide({ ...currentSide, elements: remaining });
    setSelectedTargets((prev) =>
      prev.filter((t) => t.kind !== 'text' || remaining.some((el) => el.id === t.id))
    );
  };

  const handleUploadSideBackground = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      setErrorMsg('Background file must be under 6 MB.');
      return;
    }
    setErrorMsg('');
    try {
      const { dataUrl, widthPx, heightPx } = await readImageFileWithDimensions(file, {
        maxWidth: 1200,
        maxHeight: 1200,
        maxChars: 260_000,
      });
      setDraft((prev) => {
        const nextSide =
          activeSide === 'front'
            ? { ...prev.frontSpec, backgroundImageUrl: dataUrl }
            : { ...prev.backSpec, backgroundImageUrl: dataUrl };
        const shouldAdoptDims =
          widthPx > 0 &&
          heightPx > 0 &&
          (activeSide === 'front' || !prev.customWidthPx || !prev.customHeightPx);
        return {
          ...prev,
          ...(activeSide === 'front' ? { frontSpec: nextSide } : { backSpec: nextSide }),
          ...(shouldAdoptDims
            ? {
                customWidthPx: widthPx,
                customHeightPx: heightPx,
                sizingMode: prev.sizingMode === 'default' ? 'default' : 'image_actual',
              }
            : {}),
        };
      });
    } catch {
      setErrorMsg('Failed to read image file. Please try PNG, JPG, or WebP.');
    }
  };

  const handleUploadSideLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    try {
      const compressed = await compressImageFileToDataUrl(file, {
        maxWidth: 480,
        maxHeight: 480,
        maxChars: 130_000,
        preserveAlpha: true,
      });
      setCurrentSide({
        ...currentSide,
        logoDataUrl: compressed,
        logoHeightMm: undefined,
      });
      setSelectedTarget({ kind: 'logo' });
    } catch {
      setErrorMsg('Failed to process logo image.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.name.trim().length < 2) {
      setErrorMsg('Template name must be at least 2 characters.');
      setInspectorTab('details');
      return;
    }
    setErrorMsg('');
    setSaving(true);
    try {
      const isFixed = (draft.pricingMode || 'card_tiers') === 'fixed_pack';
      const normalizedQrOnly = Math.max(0, Number(draft.qrOnlyPriceInr ?? draft.priceInr) || 0);
      const normalizedQrSmart = Math.max(
        0,
        Number(draft.qrSmartPriceInr ?? livePricingPreview.qrSmartPriceInr) || 0
      );
      const normalizedFixed = Math.max(0, Number(draft.priceInr) || 0);
      const selectedTierObj = tierOptions.find((t) => t.id === draft.designTier);
      const hasUploadedBg = Boolean(
        draft.frontSpec.backgroundImageUrl || draft.backSpec.backgroundImageUrl
      );
      const validCustomDims =
        hasUploadedBg &&
        typeof draft.customWidthPx === 'number' &&
        draft.customWidthPx > 0 &&
        typeof draft.customHeightPx === 'number' &&
        draft.customHeightPx > 0;
      const cleaned: CardTemplateRecord = {
        ...draft,
        name: draft.name.trim(),
        priceInr: isFixed ? normalizedFixed : normalizedQrOnly,
        qrOnlyPriceInr: isFixed ? normalizedFixed : normalizedQrOnly,
        qrSmartPriceInr: isFixed ? normalizedFixed : normalizedQrSmart,
        cardType: (draft.cardType || 'Matte PVC SMART').trim().slice(0, 80),
        category: (draft.category || 'Executive').trim().slice(0, 60),
        profileType: draft.profileType || 'all',
        designTier: (draft.designTier || 'designer').trim().slice(0, 40),
        designTierLabel: (draft.designTierLabel || selectedTierObj?.label || '').trim().slice(0, 60) || undefined,
        pricingMode: isFixed ? 'fixed_pack' : 'card_tiers',
        pricingModeLabel: (draft.pricingModeLabel || '').trim().slice(0, 60) || undefined,
        packNote: draft.packNote ? draft.packNote.trim().slice(0, 140) : undefined,
        tagKeywords: draft.tagKeywords,
        description: (draft.description || '').trim().slice(0, 400),
        sizingMode: validCustomDims ? (draft.sizingMode || 'image_actual') : 'default',
        customWidthPx: validCustomDims ? Math.round(draft.customWidthPx!) : undefined,
        customHeightPx: validCustomDims ? Math.round(draft.customHeightPx!) : undefined,
      };
      await onSave(cleaned);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save template.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-2xl w-full max-w-6xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-[#E9E4F5] bg-[#FAF9FE] shrink-0">
          <div>
            <h2 className="font-display font-bold text-base sm:text-lg text-[#18142C]">
              {isNew ? 'Design New Card Template' : `Visual Template Studio — ${draft.name}`}
            </h2>
            <p className="text-[11px] font-mono text-slate-500">
              {draft.templateId} · Drag any text, logo, photo, or QR element with your mouse · Double-click text to edit
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-[#F3EEFF] text-slate-500 hover:text-[#18142C]"
            aria-label="Close template studio"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Interactive Canvas (Left) + Visual Controls & Metadata (Right) */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Live Mouse-Draggable Canvas */}
          <div className="lg:col-span-6 space-y-4">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-[#F3EEFF]/70 border border-[#E9E4F5] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSide('front');
                      setSelectedTarget(null);
                      setEditingTextId(null);
                    }}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                      activeSide === 'front' ? 'bg-white text-[#18142C] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Front Side
                  </button>
                  {draft.supportsBackSide !== false ? (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSide('back');
                        setSelectedTarget(null);
                        setEditingTextId(null);
                      }}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                        activeSide === 'back' ? 'bg-white text-[#18142C] shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Back Side
                    </button>
                  ) : (
                    <span className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                      Front Only
                    </span>
                  )}
                </div>

                <div className="inline-flex rounded-xl bg-[#F3EEFF]/70 border border-[#E9E4F5] p-1">
                  <button
                    type="button"
                    onClick={() => setPreviewOrientation('landscape')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold ${
                      previewOrientation === 'landscape' ? 'bg-white text-[#18142C] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Landscape
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewOrientation('vertical')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold ${
                      previewOrientation === 'vertical' ? 'bg-white text-[#18142C] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Vertical
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 px-3 py-2 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE]">
                <span className="text-[11px] font-semibold text-slate-600">Sides Available to Users:</span>
                <label
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-not-allowed opacity-85"
                  title="Front side is always enabled as the primary side of the card."
                >
                  <input
                    type="checkbox"
                    checked
                    disabled
                    className="h-3.5 w-3.5 accent-[#7C3AED]"
                  />
                  <span>Show Front Side</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#18142C] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.supportsBackSide !== false}
                    onChange={(e) => {
                      const allowBack = e.target.checked;
                      setDraft((prev) => ({ ...prev, supportsBackSide: allowBack }));
                      if (!allowBack && activeSide === 'back') {
                        setActiveSide('front');
                        setSelectedTarget(null);
                        setEditingTextId(null);
                      }
                    }}
                    className="h-3.5 w-3.5 accent-[#7C3AED]"
                  />
                  <span>Show Back Side</span>
                </label>
              </div>
            </div>

            <div className="bg-slate-100 border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-3">
              <CardCanvasPreview
                side={currentSide}
                orientation={previewOrientation}
                sizingMode={draft.sizingMode}
                customWidthPx={draft.customWidthPx}
                customHeightPx={draft.customHeightPx}
                personalInfo={SAMPLE_PREVIEW_PERSONA}
                showPrintGuides
                interactive
                selectedTarget={selectedTarget}
                selectedTargets={selectedTargets}
                onSelectTarget={(t, additive) => {
                  if (!t) {
                    setSelectedTarget(null);
                    return;
                  }
                  if (additive) {
                    setSelectedTargets((prev) =>
                      prev.some((p) => isSameTarget(p, t))
                        ? prev.filter((p) => !isSameTarget(p, t))
                        : [...prev, t]
                    );
                  } else {
                    setSelectedTarget(t);
                  }
                  if (t?.kind === 'text') setInspectorTab('text');
                  else if (t?.kind === 'logo' || t?.kind === 'avatar' || t?.kind === 'qr' || t?.kind === 'nfc') setInspectorTab('media');
                }}
                onMoveItem={handleMoveItem}
                onMoveGroup={(updates) => setCurrentSide(applyTargetPositionsOnSide(currentSide, updates))}
                onResizeLogo={(patch) => setCurrentSide({ ...currentSide, ...patch })}
                onDragEnd={() => setGuidelines({ vertical: [], horizontal: [] })}
                guidelines={guidelines}
                editingTextId={editingTextId}
                onStartEditText={setEditingTextId}
                onUpdateTextValue={handleUpdateTextValue}
              />
              {selectedTargets.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-[#E9E4F5]">
                  <span className="text-[11px] font-semibold text-[#18142C]">
                    {selectedTargets.length} selected (Shift+Click multi-select)
                  </span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { action: 'left', icon: <AlignLeft className="h-3.5 w-3.5" /> },
                        { action: 'center', icon: <AlignCenter className="h-3.5 w-3.5" /> },
                        { action: 'right', icon: <AlignRight className="h-3.5 w-3.5" /> },
                        { action: 'top', icon: <ArrowUpToLine className="h-3.5 w-3.5" /> },
                        { action: 'middle', icon: <AlignVerticalJustifyCenter className="h-3.5 w-3.5" /> },
                        { action: 'bottom', icon: <ArrowDownToLine className="h-3.5 w-3.5" /> },
                      ] as { action: AlignAction; icon: React.ReactNode }[]
                    ).map((btn) => (
                      <button
                        key={btn.action}
                        type="button"
                        onClick={() =>
                          setCurrentSide(alignTargetsOnSide(currentSide, selectedTargets, btn.action, previewOrientation))
                        }
                        className="p-1.5 rounded border border-[#E9E4F5] bg-[#FAF9FE] hover:bg-[#7C3AED] hover:text-white text-slate-700"
                        title={`Align ${btn.action}`}
                      >
                        {btn.icon}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl bg-[#F3EEFF]/70 border border-[#DDD6FE] p-3 text-xs text-slate-700 flex items-start gap-2.5">
              <Move className="h-4 w-4 text-[#7C3AED] shrink-0 mt-0.5" />
              <span>
                <strong>Interactive Layout:</strong> Drag text blocks, Logo, Photo, or QR Code directly on the card canvas with your mouse. Double-click any text item to edit placeholders like <code className="font-mono text-[11px] bg-white px-1 rounded">{'{{FULL_NAME}}'}</code> or custom copy.
              </span>
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Right Column: Tabs for Background Upload, Text Elements, Media/QR, Template Metadata */}
          <div className="lg:col-span-6 space-y-4">
            <div className="grid grid-cols-4 gap-1 p-1 bg-[#F3EEFF]/70 border border-[#E9E4F5] rounded-xl">
              {(
                [
                  { id: 'background', label: 'Background' },
                  { id: 'text', label: 'Text & Layout' },
                  { id: 'media', label: 'Logo / QR' },
                  { id: 'details', label: 'Details & Price' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setInspectorTab(tab.id);
                    if (tab.id === 'text' && (!selectedTarget || selectedTarget.kind !== 'text') && currentSide.elements.length > 0) {
                      setSelectedTarget({ kind: 'text', id: currentSide.elements[0].id });
                    }
                  }}
                  className={`py-2 px-2 rounded-lg text-[11px] font-semibold transition-colors ${
                    inspectorTab === tab.id ? 'bg-white text-[#18142C] shadow-xs' : 'text-slate-600 hover:text-[#18142C]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {inspectorTab === 'background' && (
              <div className="p-4 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#18142C]">
                    <ImageIcon className="h-4 w-4 text-[#7C3AED]" />
                    <span>{activeSide === 'front' ? 'Front Side' : 'Back Side'} Background &amp; Artwork</span>
                  </div>
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500"
                    title="Recommended: 1082 × 709 px (Landscape) or 709 × 1082 px (Vertical) at 300 DPI."
                  >
                    <Info className="h-3.5 w-3.5 text-[#7C3AED]" />
                    <span>Auto-compressed</span>
                  </span>
                </div>

                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 leading-relaxed">
                  <strong>Uploaded artwork size:</strong> Uploaded templates can keep the image&apos;s exact size &amp; aspect ratio or use the standard card size (85.6 × 54 mm). Switch anytime under <strong>Details &amp; Price → Template Size</strong>.
                </p>

                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#18142C] hover:bg-[#2A2048] text-white text-xs font-semibold cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{currentSide.backgroundImageUrl ? 'Replace Design / Background' : 'Upload Design / Background'}</span>
                    <input type="file" accept="image/*" className="hidden" onChange={handleUploadSideBackground} />
                  </label>
                  {currentSide.backgroundImageUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraft((prev) => {
                          const nextFront =
                            activeSide === 'front'
                              ? { ...prev.frontSpec, backgroundImageUrl: '' }
                              : prev.frontSpec;
                          const nextBack =
                            activeSide === 'back'
                              ? { ...prev.backSpec, backgroundImageUrl: '' }
                              : prev.backSpec;
                          const hasAnyBg = Boolean(
                            nextFront.backgroundImageUrl || nextBack.backgroundImageUrl
                          );
                          return {
                            ...prev,
                            frontSpec: nextFront,
                            backSpec: nextBack,
                            ...(hasAnyBg
                              ? {}
                              : {
                                  sizingMode: 'default' as const,
                                  customWidthPx: undefined,
                                  customHeightPx: undefined,
                                }),
                          };
                        });
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-rose-200 bg-white text-rose-600 text-xs font-semibold hover:bg-rose-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove Background Image</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                  <ColorPaletteField
                    label="Primary Color"
                    compact
                    value={currentSide.backgroundColor || '#0B1D3A'}
                    onChange={(hex) => setCurrentSide({ ...currentSide, backgroundColor: hex })}
                  />
                  <div className="space-y-1.5">
                    <ColorPaletteField
                      label="Gradient Accent"
                      compact
                      value={currentSide.gradientTo || currentSide.backgroundColor || '#0B1D3A'}
                      onChange={(hex) => setCurrentSide({ ...currentSide, gradientTo: hex })}
                    />
                    {currentSide.gradientTo && (
                      <button
                        type="button"
                        onClick={() => setCurrentSide({ ...currentSide, gradientTo: '' })}
                        className="px-2.5 py-1 text-[11px] border border-slate-300 bg-white rounded-lg text-slate-600"
                      >
                        Use Solid Color
                      </button>
                    )}
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(currentSide.showBorder)}
                      onChange={(e) =>
                        setCurrentSide({
                          ...currentSide,
                          showBorder: e.target.checked,
                          borderColor: currentSide.borderColor || '#D4AF37',
                          borderWidthPx: currentSide.borderWidthPx || 2,
                        })
                      }
                      className="h-4 w-4 accent-[#7C3AED]"
                    />
                    <span>Show Card Outer Border ({activeSide === 'front' ? 'Front' : 'Back'})</span>
                  </label>
                  {currentSide.showBorder && (
                    <div className="space-y-2">
                      <ColorPaletteField
                        label="Card Border Color"
                        compact
                        value={currentSide.borderColor || '#D4AF37'}
                        onChange={(hex) => setCurrentSide({ ...currentSide, borderColor: hex })}
                      />
                      <div>
                        <label className="block text-[11px] text-slate-600">
                          Border Thickness: {currentSide.borderWidthPx || 2} px
                        </label>
                        <input
                          type="range"
                          min={1}
                          max={6}
                          value={currentSide.borderWidthPx || 2}
                          onChange={(e) =>
                            setCurrentSide({ ...currentSide, borderWidthPx: Number(e.target.value) })
                          }
                          className="w-full"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {inspectorTab === 'text' && (
              <div className="space-y-3.5">
                <div className="p-3.5 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#18142C] flex items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 text-[#7C3AED]" />
                      <span>Fields Shown on {activeSide === 'front' ? 'Front' : 'Back'}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAddTextOrToken('Custom Tagline', 9, false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-[11px] font-semibold"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Custom Text</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Check a field to add it to this side; uncheck to remove it.
                  </p>
                  <div className="grid grid-cols-2 gap-1.5 max-h-[210px] overflow-y-auto pr-1">
                    {filterTemplateFieldOptions(draft.profileType).map((t) => {
                      const checked = isFieldTokenPresent(t.token);
                      return (
                        <label
                          key={t.token}
                          className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                            checked
                              ? 'border-[#7C3AED] bg-[#F3EEFF] text-[#4C1D95]'
                              : 'border-[#E9E4F5] bg-white text-slate-700 hover:border-[#C4B5FD]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => handleToggleFieldToken(t, e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#7C3AED] shrink-0"
                          />
                          <span className="truncate">{t.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Clickable layer list */}
                <div className="p-3 rounded-xl border border-[#E9E4F5] space-y-2">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Elements on {activeSide === 'front' ? 'Front' : 'Back'} ({currentSide.elements.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {currentSide.elements.map((el) => {
                      const isSel = selectedEl?.id === el.id;
                      return (
                        <button
                          key={el.id}
                          type="button"
                          onClick={() => setSelectedTarget({ kind: 'text', id: el.id })}
                          className={`max-w-[180px] truncate px-2.5 py-1 rounded-lg text-[11px] font-medium border ${
                            isSel
                              ? 'bg-[#18142C] text-white border-[#18142C]'
                              : 'bg-[#FAF9FE] text-slate-700 border-[#E9E4F5] hover:border-[#DDD6FE]'
                          }`}
                        >
                          {el.text}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {selectedEl ? (
                  <div className="p-4 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#18142C]">Selected Text Properties</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentSide({
                            ...currentSide,
                            elements: currentSide.elements.filter((el) => el.id !== selectedEl.id),
                          });
                          setSelectedTarget(null);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>

                    <input
                      type="text"
                      value={selectedEl.text}
                      onChange={(e) => updateSelectedEl({ text: e.target.value })}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                      placeholder="Text or {{TOKEN}}"
                    />

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-500 mb-1">Font Family</label>
                        <select
                          value={selectedEl.fontFamily}
                          onChange={(e) => updateSelectedEl({ fontFamily: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                        >
                          {TEMPLATE_FONTS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-500 mb-1">Size (pt)</label>
                          <input
                            type="number"
                            min={6}
                            max={28}
                            step={0.5}
                            value={selectedEl.fontSizePt}
                            onChange={(e) => updateSelectedEl({ fontSizePt: Number(e.target.value) })}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                          />
                        </div>
                      </div>
                    </div>
                    <ColorPaletteField
                      label="Text Color (Hex / Palette)"
                      compact
                      value={selectedEl.color}
                      onChange={(hex) => updateSelectedEl({ color: hex })}
                    />

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateSelectedEl({ fontWeight: selectedEl.fontWeight === 'bold' ? 'normal' : 'bold' })}
                        className={`p-1.5 rounded border text-xs ${
                          selectedEl.fontWeight === 'bold' ? 'bg-[#18142C] text-white border-[#18142C]' : 'bg-white border-slate-300'
                        }`}
                        title="Bold"
                      >
                        <Bold className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateSelectedEl({ fontStyle: selectedEl.fontStyle === 'italic' ? 'normal' : 'italic' })}
                        className={`p-1.5 rounded border text-xs ${
                          selectedEl.fontStyle === 'italic' ? 'bg-[#18142C] text-white border-[#18142C]' : 'bg-white border-slate-300'
                        }`}
                        title="Italic"
                      >
                        <Italic className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedEl({ textDecoration: selectedEl.textDecoration === 'underline' ? 'none' : 'underline' })
                        }
                        className={`p-1.5 rounded border text-xs ${
                          selectedEl.textDecoration === 'underline' ? 'bg-[#18142C] text-white border-[#18142C]' : 'bg-white border-slate-300'
                        }`}
                        title="Underline"
                      >
                        <Underline className="h-3.5 w-3.5" />
                      </button>
                      <span className="h-5 w-px bg-slate-300 mx-1" />
                      <button
                        type="button"
                        onClick={() => updateSelectedEl({ uppercase: !selectedEl.uppercase })}
                        className={`px-2 py-1 rounded border text-[11px] font-bold ${
                          selectedEl.uppercase ? 'bg-[#18142C] text-white border-[#18142C]' : 'bg-white border-slate-300'
                        }`}
                        title="Uppercase"
                      >
                        AA
                      </button>
                      <span className="h-5 w-px bg-slate-300 mx-1" />
                      {(['left', 'center', 'right'] as const).map((al) => (
                        <button
                          key={al}
                          type="button"
                          onClick={() => updateSelectedEl({ align: al })}
                          className={`p-1.5 rounded border text-xs ${
                            selectedEl.align === al ? 'bg-[#7C3AED] text-white border-[#7C3AED]' : 'bg-white border-slate-300'
                          }`}
                          title={`Align ${al}`}
                        >
                          {al === 'left' ? <AlignLeft className="h-3.5 w-3.5" /> : al === 'center' ? <AlignCenter className="h-3.5 w-3.5" /> : <AlignRight className="h-3.5 w-3.5" />}
                        </button>
                      ))}
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mb-0.5">
                        <span>Arch / Curve: {selectedEl.curveDeg || 0}°</span>
                        {Boolean(selectedEl.curveDeg) && (
                          <button
                            type="button"
                            onClick={() => updateSelectedEl({ curveDeg: 0 })}
                            className="text-[10px] font-semibold text-[#7C3AED] hover:underline"
                          >
                            Flatten
                          </button>
                        )}
                      </div>
                      <input
                        type="range"
                        min={-130}
                        max={130}
                        step={5}
                        value={selectedEl.curveDeg || 0}
                        onChange={(e) => updateSelectedEl({ curveDeg: Number(e.target.value) })}
                        className="w-full"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[11px] text-slate-500">X Pos: {selectedEl.xPct}%</label>
                        <input
                          type="range"
                          min={2}
                          max={88}
                          value={selectedEl.xPct}
                          onChange={(e) => updateSelectedEl({ xPct: Number(e.target.value) })}
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500">Y Pos: {selectedEl.yPct}%</label>
                        <input
                          type="range"
                          min={2}
                          max={88}
                          value={selectedEl.yPct}
                          onChange={(e) => updateSelectedEl({ yPct: Number(e.target.value) })}
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500">Width: {selectedEl.maxWidthPct || 82}%</label>
                        <input
                          type="range"
                          min={15}
                          max={95}
                          value={selectedEl.maxWidthPct || 82}
                          onChange={(e) => updateSelectedEl({ maxWidthPct: Number(e.target.value) })}
                          className="w-full"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 px-1">
                    Click any element on the canvas or chip above to style font, alignment, color, or coordinates.
                  </p>
                )}
              </div>
            )}

            {inspectorTab === 'media' && (
              <div className="space-y-4">
                {/* Logo controls */}
                <div className="p-4 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-3">
                  <div className="text-xs font-bold text-[#18142C]">
                    Brand / Company Logo ({activeSide === 'front' ? 'Front' : 'Back'})
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium cursor-pointer hover:bg-slate-50">
                      <Upload className="h-3.5 w-3.5" />
                      <span>{currentSide.logoDataUrl ? 'Replace Logo Image' : 'Upload Logo Image'}</span>
                      <input type="file" accept="image/*" className="hidden" onChange={handleUploadSideLogo} />
                    </label>
                    {currentSide.logoDataUrl && (
                      <button
                        type="button"
                        onClick={() => setCurrentSide({ ...currentSide, logoDataUrl: '' })}
                        className="px-3 py-1.5 rounded-lg border border-rose-200 bg-white text-rose-600 text-xs font-medium"
                      >
                        Remove Logo
                      </button>
                    )}
                  </div>
                  {currentSide.logoDataUrl && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] text-slate-600">
                            Width: {currentSide.logoWidthMm || 14} mm
                          </label>
                          <input
                            type="range"
                            min={4}
                            max={85}
                            step={0.5}
                            value={currentSide.logoWidthMm || 14}
                            onChange={(e) => setCurrentSide({ ...currentSide, logoWidthMm: Number(e.target.value) })}
                            className="w-full"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-600">
                            Height: {currentSide.logoHeightMm ? `${currentSide.logoHeightMm} mm` : 'Auto'}
                          </label>
                          <input
                            type="range"
                            min={4}
                            max={85}
                            step={0.5}
                            value={currentSide.logoHeightMm || Math.round((currentSide.logoWidthMm || 14) * 0.65)}
                            onChange={(e) => setCurrentSide({ ...currentSide, logoHeightMm: Number(e.target.value) })}
                            className="w-full"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span>Drag corners on card to adjust width &amp; height</span>
                        {currentSide.logoHeightMm && (
                          <button
                            type="button"
                            onClick={() => setCurrentSide({ ...currentSide, logoHeightMm: undefined })}
                            className="text-[#7C3AED] font-semibold hover:underline"
                          >
                            Reset Ratio
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* QR & NFC & Avatar */}
                <div className="p-4 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#18142C]">
                      <QrCode className="h-3.5 w-3.5 text-[#7C3AED]" />
                      <span>QR Code Placeholder Slot</span>
                    </span>
                    <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={currentSide.showQrSlot}
                        onChange={(e) => setCurrentSide({ ...currentSide, showQrSlot: e.target.checked })}
                        className="h-4 w-4 accent-[#7C3AED]"
                      />
                      <span>Show on {activeSide}</span>
                    </label>
                  </div>
                  {currentSide.showQrSlot && (
                    <div>
                      <label className="block text-[11px] text-slate-600">
                        QR Size: {currentSide.qrSizeMm} mm (drag QR box directly on card canvas)
                      </label>
                      <input
                        type="range"
                        min={12}
                        max={28}
                        value={currentSide.qrSizeMm}
                        onChange={(e) => setCurrentSide({ ...currentSide, qrSizeMm: Number(e.target.value) })}
                        className="w-full"
                      />
                    </div>
                  )}

                  <div className="pt-3 border-t border-[#E9E4F5] space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={currentSide.showNfcIcon}
                          onChange={(e) => setCurrentSide({ ...currentSide, showNfcIcon: e.target.checked })}
                          className="h-4 w-4 accent-[#7C3AED]"
                        />
                        <Wifi className="h-3.5 w-3.5 text-[#7C3AED]" />
                        <span>Show SMART Contactless Icon</span>
                      </label>
                    </div>
                    {currentSide.showNfcIcon && (
                      <div className="space-y-2">
                        <ColorPaletteField
                          label="SMART Icon Color"
                          compact
                          value={currentSide.nfcIconColor || '#38BDF8'}
                          onChange={(hex) => setCurrentSide({ ...currentSide, nfcIconColor: hex })}
                        />
                        <div>
                          <label className="block text-[11px] text-slate-600">
                            SMART Icon Size: {currentSide.nfcSizeMm || 6} mm (drag SMART icon directly on card)
                          </label>
                          <input
                            type="range"
                            min={4}
                            max={14}
                            value={currentSide.nfcSizeMm || 6}
                            onChange={(e) => setCurrentSide({ ...currentSide, nfcSizeMm: Number(e.target.value) })}
                            className="w-full"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === 'details' && (
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Template Name *</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  />
                </div>

                {/* Live Pricing Summary */}
                <div className="rounded-xl border border-[#DDD6FE] bg-[#F3EEFF]/60 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[#18142C]">
                      Live Display Price for Customers
                    </span>
                    <span className="font-mono text-xs font-bold text-[#6D28D9]">
                      {draft.pricingMode === 'fixed_pack'
                        ? `₹${Math.max(0, Number(draft.priceInr) || 0)} Fixed Pack`
                        : `₹${Math.max(0, Number(draft.qrOnlyPriceInr ?? draft.priceInr) || 0)} QR / ₹${Math.max(0, Number(draft.qrSmartPriceInr ?? livePricingPreview.qrSmartPriceInr) || 0)} Smart`}
                    </span>
                  </div>

                  {draft.pricingMode === 'fixed_pack' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Pack Price (INR) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          value={draft.priceInr}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setDraft({
                              ...draft,
                              priceInr: val,
                              qrOnlyPriceInr: val,
                              qrSmartPriceInr: val,
                            });
                          }}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Pack Note (shown at checkout)
                        </label>
                        <input
                          type="text"
                          maxLength={140}
                          value={draft.packNote || ''}
                          onChange={(e) => setDraft({ ...draft, packNote: e.target.value })}
                          placeholder="e.g. Pack of 2 Dog Tags"
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          QR Code Only Price (INR) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          value={draft.qrOnlyPriceInr ?? draft.priceInr}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setDraft({ ...draft, qrOnlyPriceInr: val, priceInr: val });
                          }}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          QR + Smart Card (NFC) Price (INR) *
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          value={draft.qrSmartPriceInr ?? livePricingPreview.qrSmartPriceInr}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              qrSmartPriceInr: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                        />
                      </div>
                    </div>
                  )}
                  <p className="text-[10.5px] text-slate-600">
                    Tip: Choosing a Pricing Tier below auto-fills its default prices, and you can override either price right here for this template.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Card Type / Finish</label>
                    <input
                      type="text"
                      maxLength={80}
                      value={draft.cardType || ''}
                      onChange={(e) => setDraft({ ...draft, cardType: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
                    <input
                      type="text"
                      maxLength={60}
                      value={draft.category || ''}
                      onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Target Profile Type</label>
                    <select
                      value={draft.profileType || 'all'}
                      onChange={(e) =>
                        setDraft({ ...draft, profileType: e.target.value as 'all' | ProfileType })
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                    >
                      <option value="all">All Profile Types</option>
                      <option value="adult">Adult / Business</option>
                      <option value="kids">Kids Safety</option>
                      <option value="pets">Pets Recovery</option>
                      <option value="belongings">Personal Belongings</option>
                    </select>
                  </div>
                </div>

                {/* Pricing Tier Selector + SuperAdmin Manager */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Design Pricing Tier
                    </label>
                    {canManagePricingCatalog && (
                      <button
                        type="button"
                        onClick={() => setShowTierManager((v) => !v)}
                        className="text-[11px] font-semibold text-[#7C3AED] hover:underline"
                      >
                        {showTierManager ? 'Close Tier Editor' : '+ Add / Edit Pricing Tier'}
                      </button>
                    )}
                  </div>
                  <select
                    value={draft.designTier || 'designer'}
                    onChange={(e) => {
                      const nextTierId = e.target.value;
                      const found = tierOptions.find((t) => t.id === nextTierId);
                      setDraft({
                        ...draft,
                        designTier: nextTierId,
                        designTierLabel: found?.label || draft.designTierLabel,
                        ...(draft.pricingMode !== 'fixed_pack' && found
                          ? {
                              qrOnlyPriceInr: found.qrOnlyPriceInr,
                              qrSmartPriceInr: found.qrSmartPriceInr,
                              priceInr: found.qrOnlyPriceInr,
                            }
                          : {}),
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {tierOptions.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label} (₹{t.qrOnlyPriceInr} QR / ₹{t.qrSmartPriceInr} Smart)
                      </option>
                    ))}
                  </select>

                  {canManagePricingCatalog && showTierManager && (
                    <div className="p-3 rounded-xl border border-[#DDD6FE] bg-white space-y-2.5 text-xs">
                      <div className="font-semibold text-[#18142C]">
                        Manage Pricing Tiers {savingCatalog ? '(Saving...)' : ''}
                      </div>
                      <div className="space-y-2">
                        {tierOptions.map((t, idx) => (
                          <div key={t.id} className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              value={t.label}
                              aria-label="Tier name"
                              onChange={(e) => {
                                const next = [...tierOptions];
                                next[idx] = { ...t, label: e.target.value };
                                setTierOptions(next);
                              }}
                              className="col-span-5 px-2 py-1.5 border border-slate-300 rounded text-[11px]"
                            />
                            <input
                              type="number"
                              min={0}
                              value={t.qrOnlyPriceInr}
                              title="Default QR Only Price"
                              onChange={(e) => {
                                const next = [...tierOptions];
                                next[idx] = { ...t, qrOnlyPriceInr: Math.max(0, Number(e.target.value) || 0) };
                                setTierOptions(next);
                              }}
                              className="col-span-3 px-2 py-1.5 border border-slate-300 rounded text-[11px] font-mono"
                            />
                            <input
                              type="number"
                              min={0}
                              value={t.qrSmartPriceInr}
                              title="Default Smart Card Price"
                              onChange={(e) => {
                                const next = [...tierOptions];
                                next[idx] = { ...t, qrSmartPriceInr: Math.max(0, Number(e.target.value) || 0) };
                                setTierOptions(next);
                              }}
                              className="col-span-3 px-2 py-1.5 border border-slate-300 rounded text-[11px] font-mono"
                            />
                            <button
                              type="button"
                              disabled={t.id === 'minimal' || t.id === 'designer'}
                              onClick={() => void persistCatalog(tierOptions.filter((x) => x.id !== t.id), modeOptions)}
                              title={t.id === 'minimal' || t.id === 'designer' ? 'Core tier cannot be removed' : 'Delete tier'}
                              className="col-span-1 p-1.5 text-rose-600 hover:bg-rose-50 rounded disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={savingCatalog}
                        onClick={() => {
                          const found = tierOptions.find((x) => x.id === draft.designTier);
                          if (found) {
                            setDraft((prev) => ({
                              ...prev,
                              designTierLabel: found.label,
                            }));
                          }
                          void persistCatalog(tierOptions, modeOptions);
                        }}
                        className="px-3 py-1 rounded-lg bg-[#18142C] text-white text-[11px] font-semibold disabled:opacity-50"
                      >
                        Save Tier Changes
                      </button>

                      <div className="pt-2 border-t border-slate-200 grid grid-cols-12 gap-1.5 items-end">
                        <div className="col-span-5">
                          <label className="block text-[10px] text-slate-500 mb-0.5">New Tier Name</label>
                          <input
                            type="text"
                            value={newTierLabel}
                            placeholder="e.g. Metal VIP"
                            onChange={(e) => setNewTierLabel(e.target.value)}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-[11px]"
                          />
                        </div>
                        <div className="col-span-2">
                          <label className="block text-[10px] text-slate-500 mb-0.5">QR ₹</label>
                          <input
                            type="number"
                            min={0}
                            value={newTierQrPrice}
                            onChange={(e) => setNewTierQrPrice(Number(e.target.value))}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-[11px] font-mono"
                          />
                        </div>
                        <div className="col-span-3">
                          <label className="block text-[10px] text-slate-500 mb-0.5">Smart ₹</label>
                          <input
                            type="number"
                            min={0}
                            value={newTierSmartPrice}
                            onChange={(e) => setNewTierSmartPrice(Number(e.target.value))}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-[11px] font-mono"
                          />
                        </div>
                        <div className="col-span-2">
                          <button
                            type="button"
                            disabled={savingCatalog}
                            onClick={() => void handleAddTier()}
                            className="w-full px-2 py-1.5 rounded bg-[#7C3AED] text-white text-[11px] font-semibold hover:bg-[#6D28D9]"
                          >
                            + Add
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Pricing Mode Selector + SuperAdmin Manager */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Pricing Mode
                    </label>
                    {canManagePricingCatalog && (
                      <button
                        type="button"
                        onClick={() => setShowModeManager((v) => !v)}
                        className="text-[11px] font-semibold text-[#7C3AED] hover:underline"
                      >
                        {showModeManager ? 'Close Mode Editor' : '+ Add / Edit Pricing Mode'}
                      </button>
                    )}
                  </div>
                  <select
                    value={
                      modeOptions.find(
                        (m) => m.label === draft.pricingModeLabel && m.kind === draft.pricingMode
                      )?.id ||
                      draft.pricingMode ||
                      'card_tiers'
                    }
                    onChange={(e) => {
                      const found = modeOptions.find((m) => m.id === e.target.value);
                      if (found) {
                        setDraft({
                          ...draft,
                          pricingMode: found.kind,
                          pricingModeLabel: found.label,
                        });
                      } else {
                        const kind = e.target.value === 'fixed_pack' ? 'fixed_pack' : 'card_tiers';
                        setDraft({ ...draft, pricingMode: kind });
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {modeOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.kind === 'fixed_pack' ? 'Single Pack Price' : 'QR + Smart Prices'})
                      </option>
                    ))}
                  </select>

                  {canManagePricingCatalog && showModeManager && (
                    <div className="p-3 rounded-xl border border-[#DDD6FE] bg-white space-y-2.5 text-xs">
                      <div className="font-semibold text-[#18142C]">
                        Manage Pricing Modes {savingCatalog ? '(Saving...)' : ''}
                      </div>
                      <div className="space-y-1.5">
                        {modeOptions.map((m, idx) => (
                          <div key={m.id} className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              value={m.label}
                              aria-label="Mode name"
                              onChange={(e) => {
                                const next = [...modeOptions];
                                next[idx] = { ...m, label: e.target.value };
                                setModeOptions(next);
                              }}
                              className="col-span-6 px-2 py-1.5 border border-slate-300 rounded text-[11px]"
                            />
                            <select
                              value={m.kind}
                              onChange={(e) => {
                                const next = [...modeOptions];
                                next[idx] = { ...m, kind: e.target.value as 'card_tiers' | 'fixed_pack' };
                                setModeOptions(next);
                              }}
                              className="col-span-5 px-2 py-1.5 border border-slate-300 rounded text-[11px] bg-white"
                            >
                              <option value="card_tiers">QR / Smart</option>
                              <option value="fixed_pack">Fixed Pack</option>
                            </select>
                            <button
                              type="button"
                              disabled={m.id === 'card_tiers' || m.id === 'fixed_pack'}
                              onClick={() => void persistCatalog(tierOptions, modeOptions.filter((x) => x.id !== m.id))}
                              title={m.id === 'card_tiers' || m.id === 'fixed_pack' ? 'Core mode cannot be removed' : 'Delete mode'}
                              className="col-span-1 p-1.5 text-rose-600 hover:bg-rose-50 rounded disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={savingCatalog}
                        onClick={() => void persistCatalog(tierOptions, modeOptions)}
                        className="px-3 py-1 rounded-lg bg-[#18142C] text-white text-[11px] font-semibold disabled:opacity-50"
                      >
                        Save Mode Changes
                      </button>

                      <div className="pt-2 border-t border-slate-200 grid grid-cols-12 gap-1.5 items-end">
                        <div className="col-span-6">
                          <label className="block text-[10px] text-slate-500 mb-0.5">New Mode Name</label>
                          <input
                            type="text"
                            value={newModeLabel}
                            placeholder="e.g. Corporate Bulk Pack"
                            onChange={(e) => setNewModeLabel(e.target.value)}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-[11px]"
                          />
                        </div>
                        <div className="col-span-4">
                          <label className="block text-[10px] text-slate-500 mb-0.5">Behavior</label>
                          <select
                            value={newModeKind}
                            onChange={(e) => setNewModeKind(e.target.value as 'card_tiers' | 'fixed_pack')}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-[11px] bg-white"
                          >
                            <option value="card_tiers">QR / Smart</option>
                            <option value="fixed_pack">Fixed Pack</option>
                          </select>
                        </div>
                        <div className="col-span-2">
                          <button
                            type="button"
                            disabled={savingCatalog}
                            onClick={() => void handleAddMode()}
                            className="w-full px-2 py-1.5 rounded bg-[#7C3AED] text-white text-[11px] font-semibold hover:bg-[#6D28D9]"
                          >
                            + Add
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                  <textarea
                    rows={3}
                    maxLength={400}
                    value={draft.description || ''}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="Describe card finish, material, and ideal use case..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  />
                </div>

                {/* Uploaded Template Size Option */}
                {(() => {
                  const hasUploadedBg = Boolean(
                    draft.frontSpec.backgroundImageUrl || draft.backSpec.backgroundImageUrl
                  );
                  const hasDims = Boolean(
                    draft.customWidthPx &&
                      draft.customWidthPx > 0 &&
                      draft.customHeightPx &&
                      draft.customHeightPx > 0
                  );
                  const actualMm = hasDims
                    ? computeActualSizeMmFromPx(draft.customWidthPx!, draft.customHeightPx!)
                    : null;
                  const canUseActual = hasUploadedBg && hasDims;
                  return (
                    <div className="p-3.5 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#18142C]">
                          Template Size (Uploaded Templates Only)
                        </span>
                        {canUseActual && actualMm && (
                          <span className="text-[11px] font-mono text-slate-600">
                            {Math.round(draft.customWidthPx!)} × {Math.round(draft.customHeightPx!)} px ·{' '}
                            {actualMm.width.toFixed(1)} × {actualMm.height.toFixed(1)} mm
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            (draft.sizingMode || 'default') === 'default'
                              ? 'border-[#7C3AED] bg-white text-[#18142C] font-semibold'
                              : 'border-[#E9E4F5] bg-white/60 text-slate-600'
                          }`}
                        >
                          <input
                            type="radio"
                            name="modal-template-sizing-mode"
                            checked={(draft.sizingMode || 'default') === 'default'}
                            onChange={() => setDraft({ ...draft, sizingMode: 'default' })}
                            className="mt-0.5 accent-[#7C3AED]"
                          />
                          <span>
                            Default Card Size
                            <span className="block text-[10.5px] font-normal text-slate-500">
                              Standard 85.6 × 54.0 mm
                            </span>
                          </span>
                        </label>
                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs transition-colors ${
                            !canUseActual
                              ? 'opacity-55 cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400'
                              : draft.sizingMode === 'image_actual'
                              ? 'border-[#7C3AED] bg-white text-[#18142C] font-semibold cursor-pointer'
                              : 'border-[#E9E4F5] bg-white/60 text-slate-600 cursor-pointer'
                          }`}
                        >
                          <input
                            type="radio"
                            name="modal-template-sizing-mode"
                            disabled={!canUseActual}
                            checked={draft.sizingMode === 'image_actual' && canUseActual}
                            onChange={() => setDraft({ ...draft, sizingMode: 'image_actual' })}
                            className="mt-0.5 accent-[#7C3AED]"
                          />
                          <span>
                            Image Actual Size
                            <span className="block text-[10.5px] font-normal text-slate-500">
                              {canUseActual && actualMm
                                ? `Exact image ratio (${actualMm.width.toFixed(1)} × ${actualMm.height.toFixed(1)} mm)`
                                : 'Upload a background image first'}
                            </span>
                          </span>
                        </label>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex flex-wrap gap-5 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.supportsBackSide !== false}
                      onChange={(e) => {
                        const allowBack = e.target.checked;
                        setDraft({ ...draft, supportsBackSide: allowBack });
                        if (!allowBack && activeSide === 'back') {
                          setActiveSide('front');
                          setSelectedTarget(null);
                          setEditingTextId(null);
                        }
                      }}
                      className="h-4 w-4 accent-[#7C3AED]"
                    />
                    <span>Allow Back Side of Card</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.supportsVertical)}
                      onChange={(e) => setDraft({ ...draft, supportsVertical: e.target.checked })}
                      className="h-4 w-4 accent-[#7C3AED]"
                    />
                    <span>Supports Vertical Orientation</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.active}
                      onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
                      className="h-4 w-4 accent-[#7C3AED]"
                    />
                    <span>Visible to Users in Design Studio</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#18142C] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.isDefault)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          isDefault: e.target.checked,
                          active: e.target.checked ? true : draft.active,
                        })
                      }
                      className="h-4 w-4 accent-amber-600"
                    />
                    <span>Set as Default Template</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-[#E9E4F5] bg-[#FAF9FE] shrink-0">
          <div className="text-[11px] text-slate-500">
            Changes remain temporary until you click <strong>{isNew ? 'Create Template' : 'Save Template'}</strong>.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 bg-white rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 bg-[#18142C] hover:bg-[#2A2048] text-white rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving...' : isNew ? 'Create Template' : 'Save Template'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
