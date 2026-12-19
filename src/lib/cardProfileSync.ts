import { resolveCardTokens } from './printPdf';
import {
  getTargetBoundsPct,
  mmToTrimHeightPct,
  mmToTrimWidthPct,
  normalizeSideElementLayout,
} from './cardLayout';
import type {
  CardSideDesign,
  CardTemplateRecord,
  CardTextElement,
  PersonalInformation,
  ProfileRecord,
  ProfileType,
  UserRecord,
} from '../types';

const TOKEN_TO_FIELD_KEY: Record<string, string> = {
  '{{FIRST_NAME}}': 'fullName',
  '{{LAST_NAME}}': 'fullName',
  '{{FULL_NAME}}': 'fullName',
  '{{JOB_TITLE}}': 'jobTitle',
  '{{COMPANY}}': 'companyName',
  '{{BUSINESS_CATEGORY}}': 'businessCategory',
  '{{SHORT_BIO}}': 'shortBio',
  '{{MOBILE}}': 'mobile',
  '{{ALTERNATE_MOBILE}}': 'alternateMobile',
  '{{WHATSAPP}}': 'whatsapp',
  '{{EMAIL}}': 'email',
  '{{ALTERNATE_EMAIL}}': 'alternateEmail',
  '{{WEBSITE}}': 'website',
  '{{CITY_STATE}}': 'cityState',
  '{{ADDRESS}}': 'businessAddress',
  '{{PERSONAL_ADDRESS}}': 'personalAddress',
  '{{BLOOD_GROUP}}': 'bloodGroup',
  '{{EMERGENCY_NAME}}': 'emergencyContactName',
  '{{EMERGENCY_RELATION}}': 'emergencyContactRelation',
  '{{EMERGENCY_PHONE}}': 'emergencyContactPhone',
  '{{DOB}}': 'dateOfBirth',
  '{{PARENT_NAME}}': 'parentName',
  '{{PARENT_MOBILE}}': 'parentMobile',
  '{{SCHOOL_CLASS}}': 'schoolOrClass',
  '{{ALLERGIES}}': 'allergiesOrMedical',
  '{{SPECIAL_NOTES}}': 'specialNotes',
  '{{PET_TYPE}}': 'petType',
  '{{BREED}}': 'breed',
  '{{PET_GENDER}}': 'petGender',
  '{{PET_COLOR}}': 'petColor',
  '{{MICROCHIP_ID}}': 'microchipId',
  '{{OWNER_NAME}}': 'ownerName',
  '{{OWNER_MOBILE}}': 'ownerMobile',
  '{{VET_NAME}}': 'vetName',
  '{{VET_PHONE}}': 'vetPhone',
  '{{ITEM_CATEGORY}}': 'itemCategory',
  '{{BRAND_MODEL}}': 'brandModel',
  '{{SERIAL_NUMBER}}': 'serialNumber',
  '{{FINDER_NOTES}}': 'finderNotes',
};

const TOKEN_REGEX = /\{\{[A-Z0-9_]+\}\}/g;

export interface TemplateFieldOption {
  label: string;
  token: string;
  fontSizePt: number;
  bold?: boolean;
  types?: ('all' | ProfileType)[];
}

export const TEMPLATE_FIELD_OPTIONS: TemplateFieldOption[] = [
  { label: 'First Name', token: '{{FIRST_NAME}}', fontSizePt: 12, bold: true },
  { label: 'Last Name', token: '{{LAST_NAME}}', fontSizePt: 12, bold: true },
  { label: 'Full Name', token: '{{FULL_NAME}}', fontSizePt: 13, bold: true },
  { label: 'Job Title', token: '{{JOB_TITLE}}', fontSizePt: 8.5, types: ['all', 'adult'] },
  { label: 'Company', token: '{{COMPANY}}', fontSizePt: 8.5, bold: true, types: ['all', 'adult'] },
  { label: 'Phone / Mobile', token: '{{MOBILE}}', fontSizePt: 8 },
  { label: 'Alternate Phone', token: '{{ALTERNATE_MOBILE}}', fontSizePt: 8, types: ['all', 'adult'] },
  { label: 'WhatsApp', token: '{{WHATSAPP}}', fontSizePt: 8, types: ['all', 'adult'] },
  { label: 'Email', token: '{{EMAIL}}', fontSizePt: 8, types: ['all', 'adult', 'belongings'] },
  { label: 'Website', token: '{{WEBSITE}}', fontSizePt: 7.5, types: ['all', 'adult'] },
  { label: 'Category', token: '{{BUSINESS_CATEGORY}}', fontSizePt: 8, types: ['all', 'adult'] },
  { label: 'City / State', token: '{{CITY_STATE}}', fontSizePt: 7.5 },
  { label: 'Address', token: '{{ADDRESS}}', fontSizePt: 7.5, types: ['all', 'adult'] },
  { label: 'Blood Group', token: '{{BLOOD_GROUP}}', fontSizePt: 8.5, bold: true, types: ['all', 'adult', 'kids'] },
  { label: 'Emergency Name', token: '{{EMERGENCY_NAME}}', fontSizePt: 8, types: ['all', 'adult', 'kids'] },
  { label: 'Emergency Phone', token: '{{EMERGENCY_PHONE}}', fontSizePt: 8, types: ['all', 'adult', 'kids'] },
  { label: 'Parent Name', token: '{{PARENT_NAME}}', fontSizePt: 8.5, bold: true, types: ['all', 'kids'] },
  { label: 'Parent Mobile', token: '{{PARENT_MOBILE}}', fontSizePt: 8.5, types: ['all', 'kids'] },
  { label: 'School / Class', token: '{{SCHOOL_CLASS}}', fontSizePt: 8, types: ['all', 'kids'] },
  { label: 'Allergies / Medical', token: '{{ALLERGIES}}', fontSizePt: 7.5, types: ['all', 'kids', 'pets'] },
  { label: 'Pet Type', token: '{{PET_TYPE}}', fontSizePt: 8.5, types: ['all', 'pets'] },
  { label: 'Breed', token: '{{BREED}}', fontSizePt: 8, types: ['all', 'pets'] },
  { label: 'Microchip ID', token: '{{MICROCHIP_ID}}', fontSizePt: 7.5, types: ['all', 'pets'] },
  { label: 'Owner Name', token: '{{OWNER_NAME}}', fontSizePt: 8.5, bold: true, types: ['all', 'pets'] },
  { label: 'Owner Mobile', token: '{{OWNER_MOBILE}}', fontSizePt: 8.5, types: ['all', 'pets'] },
  { label: 'Vet Phone', token: '{{VET_PHONE}}', fontSizePt: 8, types: ['all', 'pets'] },
  { label: 'Item Category', token: '{{ITEM_CATEGORY}}', fontSizePt: 8.5, types: ['all', 'belongings'] },
  { label: 'Brand / Model', token: '{{BRAND_MODEL}}', fontSizePt: 8.5, types: ['all', 'belongings'] },
  { label: 'Serial / Tag ID', token: '{{SERIAL_NUMBER}}', fontSizePt: 7.5, types: ['all', 'belongings'] },
  { label: 'Finder Notes', token: '{{FINDER_NOTES}}', fontSizePt: 7.5, types: ['all', 'belongings'] },
];

export function filterTemplateFieldOptions(profileType?: 'all' | ProfileType): TemplateFieldOption[] {
  return TEMPLATE_FIELD_OPTIONS.filter(
    (t) => !profileType || profileType === 'all' || !t.types || t.types.includes(profileType)
  );
}

function getReadableTextColorForBg(bgHex?: string): string {
  const clean = (bgHex || '').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#0B1D3A' : '#FFFFFF';
}

export function buildTemplateFieldElements(
  selectedTokens: string[],
  backgroundColor?: string,
  idPrefix = 'tpl_el'
): CardTextElement[] {
  const uniqueTokens = Array.from(new Set(selectedTokens));
  const textColor = getReadableTextColorForBg(backgroundColor);
  const maxPerCol = 6;
  return uniqueTokens.map((token, idx) => {
    const opt = TEMPLATE_FIELD_OPTIONS.find((o) => o.token === token);
    const col = Math.floor(idx / maxPerCol);
    const row = idx % maxPerCol;
    const xPct = col === 0 ? 8 : Math.min(54, 8 + col * 42);
    const yPct = Math.min(82, 16 + row * 11);
    return {
      id: `${idPrefix}_${idx}_${token.replace(/[^A-Z0-9]/g, '').toLowerCase()}`,
      text: token,
      xPct,
      yPct,
      maxWidthPct: col === 0 && uniqueTokens.length <= maxPerCol ? 82 : 42,
      fontSizePt: opt?.fontSizePt ?? 9,
      fontFamily: 'Plus Jakarta Sans',
      fontWeight: opt?.bold ? 'bold' : 'normal',
      fontStyle: 'normal',
      textDecoration: 'none',
      color: textColor,
      align: 'left',
    };
  });
}

/**
 * Combines stored profile personalInformation with account-level UserRecord fallbacks
 * so templates always start populated with the user's known details.
 */
export function buildEffectiveProfileInfo(
  profile?: Partial<ProfileRecord> | null,
  userRecord?: Pick<UserRecord, 'displayName' | 'email' | 'phone'> | null
): Partial<PersonalInformation> {
  const pi: Partial<PersonalInformation> = profile?.personalInformation || {};
  const pType = profile?.profileType || 'adult';
  const fallbackName = pi.fullName?.trim() || (pType === 'adult' ? userRecord?.displayName?.trim() || '' : '');
  const fallbackEmail = pi.email?.trim() || userRecord?.email?.trim() || '';
  const fallbackMobile = pi.mobile?.trim() || userRecord?.phone?.trim() || '';

  return {
    ...pi,
    ...(fallbackName ? { fullName: fallbackName } : {}),
    ...(fallbackEmail ? { email: fallbackEmail } : {}),
    ...(fallbackMobile ? { mobile: fallbackMobile } : {}),
    ...(pType === 'kids' && !pi.parentName?.trim() && userRecord?.displayName?.trim()
      ? { parentName: userRecord.displayName.trim() }
      : {}),
    ...(pType === 'kids' && !pi.parentMobile?.trim() && fallbackMobile
      ? { parentMobile: fallbackMobile }
      : {}),
    ...(pType === 'pets' && !pi.ownerName?.trim() && userRecord?.displayName?.trim()
      ? { ownerName: userRecord.displayName.trim() }
      : {}),
    ...(pType === 'pets' && !pi.ownerMobile?.trim() && fallbackMobile
      ? { ownerMobile: fallbackMobile }
      : {}),
  };
}

export function detectAllFieldKeysFromText(text: string): string[] {
  const matches = (text || '').match(TOKEN_REGEX) || [];
  const keys: string[] = [];
  for (const m of matches) {
    const k = TOKEN_TO_FIELD_KEY[m];
    if (k && !keys.includes(k)) keys.push(k);
  }
  return keys;
}

export function detectFieldKeyFromText(text: string): string | undefined {
  return detectAllFieldKeysFromText(text)[0];
}

export function hasRealProfileValueForToken(
  token: string,
  info: Partial<PersonalInformation>
): boolean {
  const trim = (v?: string) => (v || '').trim();
  switch (token) {
    case '{{FIRST_NAME}}':
      return Boolean(trim(info.fullName));
    case '{{LAST_NAME}}': {
      const parts = trim(info.fullName).split(/\s+/).filter(Boolean);
      return parts.length > 1;
    }
    case '{{FULL_NAME}}':
      return Boolean(trim(info.fullName));
    case '{{JOB_TITLE}}':
      return Boolean(trim(info.jobTitle));
    case '{{COMPANY}}':
      return Boolean(trim(info.companyName));
    case '{{BUSINESS_CATEGORY}}':
      return Boolean(trim(info.businessCategory));
    case '{{SHORT_BIO}}':
      return Boolean(trim(info.shortBio));
    case '{{MOBILE}}':
      return Boolean(trim(info.mobile) || trim(info.parentMobile) || trim(info.ownerMobile));
    case '{{ALTERNATE_MOBILE}}':
      return Boolean(trim(info.alternateMobile));
    case '{{WHATSAPP}}':
      return Boolean(trim(info.whatsapp) || trim(info.mobile) || trim(info.ownerMobile));
    case '{{EMAIL}}':
      return Boolean(trim(info.email));
    case '{{ALTERNATE_EMAIL}}':
      return Boolean(trim(info.alternateEmail));
    case '{{WEBSITE}}':
      return Boolean(trim(info.website));
    case '{{CITY_STATE}}':
      return Boolean(trim(info.city) || trim(info.state));
    case '{{ADDRESS}}':
      return Boolean(
        trim(info.businessAddress) ||
          trim(info.personalAddress) ||
          trim(info.city) ||
          trim(info.state) ||
          trim(info.pinCode)
      );
    case '{{PERSONAL_ADDRESS}}':
      return Boolean(
        trim(info.personalAddress) ||
          trim(info.businessAddress) ||
          trim(info.city) ||
          trim(info.state) ||
          trim(info.pinCode)
      );
    case '{{BLOOD_GROUP}}':
      return Boolean(trim(info.bloodGroup));
    case '{{EMERGENCY_NAME}}':
      return Boolean(trim(info.emergencyContactName) || trim(info.parentName) || trim(info.ownerName));
    case '{{EMERGENCY_RELATION}}':
      return Boolean(trim(info.emergencyContactRelation));
    case '{{EMERGENCY_PHONE}}':
      return Boolean(
        trim(info.emergencyContactPhone) ||
          trim(info.parentMobile) ||
          trim(info.ownerMobile) ||
          trim(info.mobile)
      );
    case '{{DOB}}':
      return Boolean(trim(info.dateOfBirth));
    case '{{PARENT_NAME}}':
      return Boolean(trim(info.parentName) || trim(info.emergencyContactName));
    case '{{PARENT_MOBILE}}':
      return Boolean(trim(info.parentMobile) || trim(info.emergencyContactPhone) || trim(info.mobile));
    case '{{SCHOOL_CLASS}}':
      return Boolean(trim(info.schoolOrClass));
    case '{{ALLERGIES}}':
      return Boolean(trim(info.allergiesOrMedical));
    case '{{SPECIAL_NOTES}}':
      return Boolean(trim(info.specialNotes));
    case '{{PET_TYPE}}':
      return Boolean(trim(info.petType));
    case '{{BREED}}':
      return Boolean(trim(info.breed));
    case '{{PET_GENDER}}':
      return Boolean(trim(info.petGender));
    case '{{PET_COLOR}}':
      return Boolean(trim(info.petColor));
    case '{{MICROCHIP_ID}}':
      return Boolean(trim(info.microchipId));
    case '{{OWNER_NAME}}':
      return Boolean(trim(info.ownerName));
    case '{{OWNER_MOBILE}}':
      return Boolean(trim(info.ownerMobile) || trim(info.mobile));
    case '{{VET_NAME}}':
      return Boolean(trim(info.vetName));
    case '{{VET_PHONE}}':
      return Boolean(trim(info.vetPhone));
    case '{{ITEM_CATEGORY}}':
      return Boolean(
        info.itemCategory === 'Other' ? trim(info.itemCategoryOther) || 'Other' : trim(info.itemCategory)
      );
    case '{{BRAND_MODEL}}':
      return Boolean(trim(info.brandModel));
    case '{{SERIAL_NUMBER}}':
      return Boolean(trim(info.serialNumber));
    case '{{FINDER_NOTES}}':
      return Boolean(trim(info.finderNotes));
    default:
      return false;
  }
}

export function isTokenResolvedToRealValue(
  text: string,
  info: Partial<PersonalInformation>
): boolean {
  const tokens = (text || '').match(TOKEN_REGEX);
  if (!tokens || tokens.length === 0) return false;
  return tokens.every((tk) => hasRealProfileValueForToken(tk, info));
}

function resolvePartialTokens(
  sourceText: string,
  info: Partial<PersonalInformation>
): { resolved: string; hadResolvableTokens: boolean } {
  const tokens = (sourceText || '').match(TOKEN_REGEX);
  if (!tokens || tokens.length === 0) {
    return { resolved: sourceText, hadResolvableTokens: false };
  }
  let nextText = sourceText;
  let anyResolved = false;
  for (const tk of new Set(tokens)) {
    if (hasRealProfileValueForToken(tk, info)) {
      const resolvedSingle = resolveCardTokens(tk, info);
      nextText = nextText.split(tk).join(resolvedSingle);
      anyResolved = true;
    }
  }
  return { resolved: nextText, hadResolvableTokens: anyResolved };
}

function materializeElementWithProfile(
  el: CardTextElement,
  info: Partial<PersonalInformation>
): CardTextElement {
  const tokenExpr = el.sourceTokenText || el.text;
  const detectedKeys = detectAllFieldKeysFromText(tokenExpr);
  const mergedKeys = Array.from(
    new Set([
      ...(el.fieldKey ? [el.fieldKey] : []),
      ...(el.fieldKeys || []),
      ...detectedKeys,
    ])
  );
  const primaryKey = el.fieldKey || mergedKeys[0];
  const rawTokens = (el.text || '').match(TOKEN_REGEX);

  // Case 1: Element currently still holds {{TOKEN}} placeholders directly
  if (rawTokens && rawTokens.length > 0) {
    const { resolved } = resolvePartialTokens(el.text, info);
    return {
      ...el,
      text: resolved,
      sourceTokenText: el.sourceTokenText || el.text,
      lastSyncedText: resolved,
      ...(primaryKey ? { fieldKey: primaryKey } : {}),
      ...(mergedKeys.length > 1 ? { fieldKeys: mergedKeys } : {}),
    };
  }

  // Case 2: Element was auto-filled earlier and NOT manually customized by user — re-sync if profile info changed (e.g. Dog Name -> Pluto)
  if (
    el.sourceTokenText &&
    el.lastSyncedText !== undefined &&
    el.text === el.lastSyncedText
  ) {
    const { resolved } = resolvePartialTokens(el.sourceTokenText, info);
    return {
      ...el,
      text: resolved,
      lastSyncedText: resolved,
      ...(primaryKey ? { fieldKey: primaryKey } : {}),
      ...(mergedKeys.length > 1 ? { fieldKeys: mergedKeys } : {}),
    };
  }

  return {
    ...el,
    ...(primaryKey && !el.fieldKey ? { fieldKey: primaryKey } : {}),
    ...(mergedKeys.length > 1 ? { fieldKeys: mergedKeys } : {}),
  };
}

/**
 * Clones a template or default card side and immediately materializes the user's
 * filled profile values directly into text elements while tagging `fieldKey` + `sourceTokenText`
 * so elements remain directly editable AND automatically re-sync when profile fields change unless manually edited.
 */
export function populateSideWithProfileInfo(
  side: CardSideDesign,
  info: Partial<PersonalInformation>,
  orientation: 'landscape' | 'vertical' = 'landscape'
): CardSideDesign {
  const cloned = normalizeSideElementLayout(side, orientation);
  const resolvedAvatarUrl = cloned.showAvatar
    ? cloned.avatarDataUrl || info.photoDataUrl || ''
    : cloned.avatarDataUrl || '';
  return {
    ...cloned,
    ...(resolvedAvatarUrl ? { avatarDataUrl: resolvedAvatarUrl } : {}),
    avatarSizeMm: cloned.avatarSizeMm || 15,
    elements: (cloned.elements || []).map((el) => materializeElementWithProfile(el, info)),
  };
}

/**
 * Safely refreshes an already-loaded draft or saved design so any element that still contains
 * unresolved {{TOKEN}} placeholders or matches its last auto-synced snapshot picks up updated profile data
 * without touching manual custom user edits.
 */
export function refreshUneditedSideWithProfileInfo(
  side: CardSideDesign,
  info: Partial<PersonalInformation>
): CardSideDesign {
  const cloned = JSON.parse(JSON.stringify(side)) as CardSideDesign;
  const isRedundantProfilePhoto =
    !cloned.showAvatar && Boolean(info.photoDataUrl) && cloned.avatarDataUrl === info.photoDataUrl;
  const resolvedAvatarUrl = cloned.showAvatar
    ? cloned.avatarDataUrl || info.photoDataUrl || ''
    : isRedundantProfilePhoto
    ? ''
    : cloned.avatarDataUrl || '';
  const { avatarDataUrl: _ignoredAvatar, ...restCloned } = cloned;
  return {
    ...restCloned,
    ...(resolvedAvatarUrl ? { avatarDataUrl: resolvedAvatarUrl } : {}),
    elements: (cloned.elements || []).map((el) => materializeElementWithProfile(el, info)),
  };
}

/**
 * Automatically selects the best matching card/tag template for a user's profile:
 * - Dog profile (`pets` with `petType === 'Dog'`) -> Dog Tag template (`pet-dog-tag-classic`)
 * - Helmet / Bike belonging (`belongings` with Helmet/Bike) -> Round Helmet Sticker (`belongings-helmet-sticker-round`)
 * - Kids / Pets / Belongings -> matching profileType template
 * - Adult -> admin-selected default template
 */
export function selectDefaultTemplateForProfile(
  profile: Partial<ProfileRecord> | null | undefined,
  templates: CardTemplateRecord[]
): CardTemplateRecord | undefined {
  if (!templates || templates.length === 0) return undefined;
  const activeProfileType: ProfileType = profile?.profileType || 'adult';
  const pi = profile?.personalInformation;

  if (activeProfileType === 'pets') {
    const petSignal = `${pi?.petType || ''} ${profile?.profileLabel || ''} ${pi?.fullName || ''}`.toLowerCase();
    if (!pi?.petType || petSignal.includes('dog') || petSignal.includes('puppy')) {
      const dogTpl =
        templates.find((t) => t.templateId === 'pet-dog-tag-classic') ||
        templates.find((t) => (t.tagKeywords || []).some((k) => k.toLowerCase() === 'dog'));
      if (dogTpl) return dogTpl;
    }
    return (
      templates.find((t) => t.profileType === 'pets' && t.isDefault) ||
      templates.find((t) => t.profileType === 'pets') ||
      templates.find((t) => t.isDefault) ||
      templates[0]
    );
  }

  if (activeProfileType === 'belongings') {
    const itemSignal = `${pi?.itemCategory || ''} ${pi?.itemCategoryOther || ''} ${profile?.profileLabel || ''} ${pi?.fullName || ''}`.toLowerCase();
    if (itemSignal.includes('helmet') || itemSignal.includes('bike') || itemSignal.includes('motorcycle')) {
      const helmetTpl =
        templates.find((t) => t.templateId === 'belongings-helmet-sticker-round') ||
        templates.find((t) => (t.tagKeywords || []).some((k) => k.toLowerCase() === 'helmet'));
      if (helmetTpl) return helmetTpl;
    }
    return (
      templates.find((t) => t.profileType === 'belongings' && t.isDefault) ||
      templates.find((t) => t.profileType === 'belongings') ||
      templates.find((t) => t.isDefault) ||
      templates[0]
    );
  }

  if (activeProfileType === 'kids') {
    return (
      templates.find((t) => t.profileType === 'kids' && t.isDefault) ||
      templates.find((t) => t.profileType === 'kids') ||
      templates.find((t) => t.isDefault) ||
      templates[0]
    );
  }

  return templates.find((t) => t.isDefault) || templates[0];
}

export function doesSideContainField(
  side: CardSideDesign,
  opt: { key: string; insertText: string }
): boolean {
  const insert = opt.insertText.trim();
  const isTokenInsert = /^\{\{[A-Z0-9_]+\}\}$/.test(insert);
  return (side.elements || []).some((el) => {
    if (el.fieldKey && el.fieldKey === opt.key) return true;
    if (el.fieldKeys && el.fieldKeys.includes(opt.key)) return true;
    const textTrimmed = (el.text || '').trim();
    if (!textTrimmed || !insert) return false;
    if (textTrimmed === insert) return true;
    if (isTokenInsert && textTrimmed.includes(insert)) return true;
    const detectedKeys = detectAllFieldKeysFromText(textTrimmed);
    return detectedKeys.includes(opt.key);
  });
}

function isHexColorDark(hex?: string): boolean {
  if (!hex || hex === 'transparent') return false;
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (full.length !== 6) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.54;
}

function getZoneContrastColor(side: CardSideDesign, xCenterPct: number, yCenterPct: number): string {
  const shapes = side.shapes || [];
  let bgHex = side.backgroundColor || '#FFFFFF';
  for (const shp of shapes) {
    if (
      shp.color &&
      shp.color !== 'transparent' &&
      (shp.kind === 'rect' || shp.kind === 'pill') &&
      shp.widthPct >= 14 &&
      shp.heightPct >= 8 &&
      xCenterPct >= shp.xPct &&
      xCenterPct <= shp.xPct + shp.widthPct &&
      yCenterPct >= shp.yPct &&
      yCenterPct <= shp.yPct + shp.heightPct
    ) {
      bgHex = shp.color;
    }
  }
  return isHexColorDark(bgHex) ? '#F8FAFC' : '#0B1D3A';
}

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  padX = 1.5,
  padY = 1.5
): boolean {
  return (
    a.x < b.x + b.w + padX &&
    a.x + a.w + padX > b.x &&
    a.y < b.y + b.h + padY &&
    a.y + a.h + padY > b.y
  );
}

export function getNextCleanCardTextSlot(
  side: CardSideDesign,
  orientation: 'landscape' | 'vertical' = 'landscape'
): {
  xPct: number;
  yPct: number;
  maxWidthPct: number;
  align: 'left' | 'center' | 'right';
  suggestedColor: string;
} {
  const elements = side.elements || [];
  const qrBox = side.showQrSlot
    ? getTargetBoundsPct(side, { kind: 'qr' }, orientation)
    : null;
  const avatarBox = side.showAvatar
    ? getTargetBoundsPct(side, { kind: 'avatar' }, orientation)
    : null;
  const logoBox = side.logoDataUrl
    ? {
        xPct: side.logoX,
        yPct: side.logoY,
        wPct: mmToTrimWidthPct(side.logoWidthMm || 14, orientation),
        hPct:
          side.logoHeightMm && side.logoHeightMm > 0
            ? mmToTrimHeightPct(side.logoHeightMm, orientation)
            : mmToTrimWidthPct(side.logoWidthMm || 14, orientation) * 0.65,
      }
    : null;

  const occupiedRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  if (qrBox) occupiedRects.push({ x: qrBox.xPct, y: qrBox.yPct, w: qrBox.wPct, h: qrBox.hPct });
  if (avatarBox) occupiedRects.push({ x: avatarBox.xPct, y: avatarBox.yPct, w: avatarBox.wPct, h: avatarBox.hPct });
  if (logoBox) occupiedRects.push({ x: logoBox.xPct, y: logoBox.yPct, w: logoBox.wPct, h: logoBox.hPct });

  for (const el of elements) {
    const b = getTargetBoundsPct(side, { kind: 'text', id: el.id }, orientation);
    if (b) {
      occupiedRects.push({ x: b.xPct, y: b.yPct, w: b.wPct, h: Math.max(6.5, b.hPct) });
    }
  }
  for (const shp of side.shapes || []) {
    // Avoid placing text over foreground rules/pills (skip large background panel rects)
    if (shp.kind === 'line' || (shp.kind === 'pill' && shp.heightPct <= 14)) {
      occupiedRects.push({ x: shp.xPct, y: shp.yPct, w: shp.widthPct, h: Math.max(2.5, shp.heightPct) });
    }
  }

  // Detect dominant column & alignment from existing elements on this side
  let primaryX = 8;
  let primaryMaxW = 82;
  let primaryAlign: 'left' | 'center' | 'right' = 'left';

  if (elements.length > 0) {
    const counts = new Map<string, { count: number; xPct: number; maxWidthPct: number; align: 'left' | 'center' | 'right' }>();
    for (const el of elements) {
      const x = Number((el.xPct ?? 8).toFixed(0));
      const w = Number((el.maxWidthPct || 54).toFixed(0));
      const al = el.align || 'left';
      const key = `${x}:${w}:${al}`;
      const cur = counts.get(key);
      counts.set(key, { count: (cur?.count || 0) + 1, xPct: el.xPct, maxWidthPct: el.maxWidthPct || 54, align: al });
    }
    const dominant = [...counts.values()].sort((a, b) => b.count - a.count)[0];
    if (dominant && dominant.count >= Math.max(1, Math.floor(elements.length / 2))) {
      primaryX = dominant.xPct;
      primaryMaxW = Math.max(30, Math.min(84, dominant.maxWidthPct));
      primaryAlign = dominant.align;
    }
  } else {
    const hasRightQr = Boolean(side.showQrSlot && (side.qrSlotX ?? 68) >= 48);
    const hasLeftQr = Boolean(side.showQrSlot && (side.qrSlotX ?? 68) < 42);
    const hasLeftAvatar = Boolean(side.showAvatar && (side.avatarX ?? 8) < 38);
    primaryX = hasLeftAvatar
      ? Math.max(8, Math.min(48, (side.avatarX ?? 8) + 26))
      : hasLeftQr
        ? Math.max(8, Math.min(48, (side.qrSlotX ?? 8) + 26))
        : 8;
    primaryMaxW = hasRightQr
      ? Math.max(34, Math.min(82, (side.qrSlotX ?? 68) - primaryX - 4))
      : Math.max(36, Math.min(84, 92 - primaryX));
  }

  const candidateColumns: Array<{ xPct: number; maxWidthPct: number; align: 'left' | 'center' | 'right' }> = [
    { xPct: primaryX, maxWidthPct: primaryMaxW, align: primaryAlign },
  ];

  // Fallback clean left column if primary was narrow/full
  const hasRightQr = Boolean(side.showQrSlot && (side.qrSlotX ?? 68) >= 48);
  const leftFallbackW = hasRightQr ? Math.max(34, (side.qrSlotX ?? 68) - 12) : 82;
  if (Math.abs(primaryX - 8) > 6) {
    candidateColumns.push({ xPct: 8, maxWidthPct: leftFallbackW, align: 'left' });
  }
  if (!hasRightQr && Math.abs(primaryX - 50) > 6) {
    candidateColumns.push({ xPct: 50, maxWidthPct: 44, align: primaryAlign === 'center' ? 'center' : 'left' });
  }

  const candidateRows = [12, 20, 28, 36, 44, 52, 60, 68, 76, 84, 88];
  const boxH = 7;

  for (const col of candidateColumns) {
    for (const y of candidateRows) {
      const cand = { x: col.xPct, y, w: col.maxWidthPct, h: boxH };
      const collides = occupiedRects.some((r) => boxesOverlap(cand, r, 1.5, 1.5));
      if (!collides) {
        return {
          xPct: Number(col.xPct.toFixed(1)),
          yPct: y,
          maxWidthPct: Number(col.maxWidthPct.toFixed(0)),
          align: col.align,
          suggestedColor: getZoneContrastColor(side, col.xPct + col.maxWidthPct / 2, y + 3),
        };
      }
    }
  }

  const fallbackY = Math.min(86, 16 + (elements.length % 7) * 9);
  return {
    xPct: Number(primaryX.toFixed(1)),
    yPct: fallbackY,
    maxWidthPct: Number(primaryMaxW.toFixed(0)),
    align: primaryAlign,
    suggestedColor: getZoneContrastColor(side, primaryX + primaryMaxW / 2, fallbackY + 3),
  };
}

