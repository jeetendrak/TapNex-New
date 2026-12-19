import type {
  CardDesignTier,
  CardPricingModeOption,
  CardPricingTierOption,
  CardTechnologyType,
  CardTemplateRecord,
} from '../types';

export const CARD_TIER_PRICING: Record<CardDesignTier, Record<CardTechnologyType, number>> = {
  minimal: {
    qr_only: 499,
    qr_smart: 999,
  },
  designer: {
    qr_only: 599,
    qr_smart: 1499,
  },
};

export const DEFAULT_CARD_PRICING_TIERS: CardPricingTierOption[] = [
  { id: 'minimal', label: 'Minimal Design', qrOnlyPriceInr: 499, qrSmartPriceInr: 999 },
  { id: 'designer', label: 'Designer Card', qrOnlyPriceInr: 599, qrSmartPriceInr: 1499 },
];

export const DEFAULT_CARD_PRICING_MODES: CardPricingModeOption[] = [
  { id: 'card_tiers', label: 'Card Tiers (QR / Smart Card)', kind: 'card_tiers' },
  { id: 'fixed_pack', label: 'Fixed Multi-Tag / Sticker Pack', kind: 'fixed_pack' },
];

export function mergePricingTiers(custom?: CardPricingTierOption[]): CardPricingTierOption[] {
  if (!Array.isArray(custom) || custom.length === 0) return DEFAULT_CARD_PRICING_TIERS;
  const cleaned = custom
    .filter((t) => t && typeof t.id === 'string' && t.id.trim() && typeof t.label === 'string' && t.label.trim())
    .map((t) => ({
      id: t.id.trim().slice(0, 40),
      label: t.label.trim().slice(0, 60),
      qrOnlyPriceInr: Math.max(0, Number(t.qrOnlyPriceInr) || 0),
      qrSmartPriceInr: Math.max(0, Number(t.qrSmartPriceInr) || 0),
    }));
  return cleaned.length > 0 ? cleaned : DEFAULT_CARD_PRICING_TIERS;
}

export function mergePricingModes(custom?: CardPricingModeOption[]): CardPricingModeOption[] {
  if (!Array.isArray(custom) || custom.length === 0) return DEFAULT_CARD_PRICING_MODES;
  const cleaned = custom
    .filter(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        m.id.trim() &&
        typeof m.label === 'string' &&
        m.label.trim() &&
        (m.kind === 'card_tiers' || m.kind === 'fixed_pack')
    )
    .map((m) => ({
      id: m.id.trim().slice(0, 40),
      label: m.label.trim().slice(0, 60),
      kind: m.kind,
    }));
  return cleaned.length > 0 ? cleaned : DEFAULT_CARD_PRICING_MODES;
}

export const SPECIAL_PACK_PRICING = {
  dogTagPairInr: 599,
  dogTagPackNote: 'Pack of 2 Dog Tags · Collar belt not included',
  helmetStickerPairInr: 299,
  helmetStickerPackNote: 'Pack of 2 QR Stickers (1 for Helmet & 1 for Bike)',
} as const;

const MINIMAL_TEMPLATE_IDS = new Set([
  'azure-tech-waves',
  'minimal-white',
  'blue-gradient',
  'modern-business',
  'slate-wave-minimal',
  'blank-custom',
]);

const FIXED_PACK_TEMPLATE_CONFIG: Record<
  string,
  { priceInr: number; packNote: string; cardType: string }
> = {
  'pet-dog-tag-classic': {
    priceInr: SPECIAL_PACK_PRICING.dogTagPairInr,
    packNote: SPECIAL_PACK_PRICING.dogTagPackNote,
    cardType: 'Dog Tags (Pack of 2 · Collar Belt Not Included)',
  },
  'belongings-helmet-sticker-round': {
    priceInr: SPECIAL_PACK_PRICING.helmetStickerPairInr,
    packNote: SPECIAL_PACK_PRICING.helmetStickerPackNote,
    cardType: 'Helmet & Bike Round QR Stickers (Pack of 2)',
  },
};

export function resolveTemplateDesignTier(
  template?: Pick<CardTemplateRecord, 'templateId' | 'designTier' | 'category'> | null
): CardDesignTier {
  if (template?.designTier === 'minimal' || template?.designTier === 'designer') {
    return template.designTier;
  }
  if (template?.templateId && MINIMAL_TEMPLATE_IDS.has(template.templateId)) {
    return 'minimal';
  }
  const cat = (template?.category || '').toLowerCase();
  if (cat.includes('minimal') || cat.includes('custom upload')) {
    return 'minimal';
  }
  return 'designer';
}

export interface ResolvedCardPricing {
  unitPriceInr: number;
  designTier: CardDesignTier;
  designTierId: string;
  designTierLabel: string;
  cardTechnology: CardTechnologyType;
  pricingMode: 'card_tiers' | 'fixed_pack';
  pricingModeLabel: string;
  qrOnlyPriceInr: number;
  qrSmartPriceInr: number;
  packNote?: string;
  editionLabel: string;
  cardTypeLabel: string;
}

export function resolveCardPricing(
  template?: Partial<CardTemplateRecord> | null,
  selectedTechnology: CardTechnologyType = 'qr_smart',
  customTiers?: CardPricingTierOption[]
): ResolvedCardPricing {
  const tplId = template?.templateId || '';
  const fixedCfg = FIXED_PACK_TEMPLATE_CONFIG[tplId];
  const tierCatalog = mergePricingTiers(customTiers);
  const explicitTierId = typeof template?.designTier === 'string' ? template.designTier.trim() : '';
  const baseTier = resolveTemplateDesignTier(template as CardTemplateRecord);
  const matchedTierOption =
    tierCatalog.find((t) => t.id === explicitTierId) ||
    tierCatalog.find((t) => t.id === baseTier) ||
    DEFAULT_CARD_PRICING_TIERS.find((t) => t.id === baseTier)!;
  const designTierId = explicitTierId || matchedTierOption.id;
  const tierLabel =
    (template?.designTierLabel || '').trim() ||
    matchedTierOption.label ||
    (baseTier === 'minimal' ? 'Minimal Design' : 'Designer Card');

  const isExplicitCardTiers = template?.pricingMode === 'card_tiers';
  const useFixedPack =
    template?.pricingMode === 'fixed_pack' || (!isExplicitCardTiers && Boolean(fixedCfg));

  if (useFixedPack) {
    const unitPriceInr =
      typeof template?.priceInr === 'number' && Number.isFinite(template.priceInr) && template.priceInr > 0
        ? template.priceInr
        : fixedCfg?.priceInr ?? SPECIAL_PACK_PRICING.dogTagPairInr;
    const packNote = template?.packNote || fixedCfg?.packNote || 'Pack of 2 Smart Tags';
    const cardTypeLabel = fixedCfg?.cardType || template?.cardType || packNote;
    return {
      unitPriceInr,
      designTier: baseTier,
      designTierId,
      designTierLabel: tierLabel,
      cardTechnology: 'qr_only',
      pricingMode: 'fixed_pack',
      pricingModeLabel: (template?.pricingModeLabel || '').trim() || 'Fixed Multi-Tag / Sticker Pack',
      qrOnlyPriceInr: unitPriceInr,
      qrSmartPriceInr: unitPriceInr,
      packNote,
      editionLabel: packNote,
      cardTypeLabel,
    };
  }

  const defaultQrOnly = matchedTierOption?.qrOnlyPriceInr ?? CARD_TIER_PRICING[baseTier].qr_only;
  const defaultQrSmart = matchedTierOption?.qrSmartPriceInr ?? CARD_TIER_PRICING[baseTier].qr_smart;

  const hasExplicitQrOnly =
    typeof template?.qrOnlyPriceInr === 'number' &&
    Number.isFinite(template.qrOnlyPriceInr) &&
    template.qrOnlyPriceInr > 0;
  const hasExplicitQrSmart =
    typeof template?.qrSmartPriceInr === 'number' &&
    Number.isFinite(template.qrSmartPriceInr) &&
    template.qrSmartPriceInr > 0;

  // Backwards compatibility: if a SuperAdmin previously changed only the single `priceInr` field
  // (e.g. changing 599/999/1499 to 500) before separate QR/Smart prices existed, honor it as QR Only.
  const hasCustomLegacyPrice =
    !hasExplicitQrOnly &&
    typeof template?.priceInr === 'number' &&
    Number.isFinite(template.priceInr) &&
    template.priceInr > 0 &&
    template.priceInr !== defaultQrOnly &&
    template.priceInr !== defaultQrSmart;

  const qrOnlyPriceInr = hasExplicitQrOnly
    ? Number(template!.qrOnlyPriceInr)
    : hasCustomLegacyPrice
      ? Number(template!.priceInr)
      : defaultQrOnly;

  const qrSmartPriceInr = hasExplicitQrSmart
    ? Number(template!.qrSmartPriceInr)
    : defaultQrSmart;

  const cardTechnology: CardTechnologyType = selectedTechnology === 'qr_only' ? 'qr_only' : 'qr_smart';
  const unitPriceInr = cardTechnology === 'qr_only' ? qrOnlyPriceInr : qrSmartPriceInr;
  const techLabel = cardTechnology === 'qr_only' ? 'QR Code Only' : 'QR + Smart Card (NFC)';

  return {
    unitPriceInr,
    designTier: baseTier,
    designTierId,
    designTierLabel: tierLabel,
    cardTechnology,
    pricingMode: 'card_tiers',
    pricingModeLabel: (template?.pricingModeLabel || '').trim() || 'Card Tiers (QR / Smart Card)',
    qrOnlyPriceInr,
    qrSmartPriceInr,
    editionLabel: `${tierLabel} · ${techLabel}`,
    cardTypeLabel: `${tierLabel} — ${techLabel}`,
  };
}
