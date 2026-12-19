import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUp,
  ArrowDown,
  Check,
  Copy,
  ExternalLink,
  Plus,
  Trash2,
  Eye,
  CreditCard,
  UserCheck,
  Upload,
  Lock,
  X,
  SlidersHorizontal,
  Share2,
  ListPlus,
} from 'lucide-react';
import { PortalLayout } from '../../components/PortalLayout';
import { CustomerOverviewDashboard } from '../../components/CustomerOverviewDashboard';
import { CardDesignPreviewModal } from '../../components/CardDesignPreviewModal';
import { RichBioEditor } from '../../components/RichBioEditor';
import { ScreenProtectionShield } from '../../components/ScreenProtectionShield';
import {
  ProfilePhotoEditorModal,
  autoFitImageToSquareDataUrl,
  readImageFileAsDataUrl,
} from '../../components/ProfilePhotoEditorModal';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import {
  calculateProfileCompletion,
  copyProfileFieldsBySelection,
  createAdditionalProfile,
  deleteDigitalProfile,
  ensureUniqueAutoProfileSlug,
  extractTimestampMs,
  generateAutoProfileSlug,
  getCustomerOrders,
  getUserDesigns,
  getUserProfiles,
  isOrderPaymentConfirmed,
  isSlugAvailable,
  maskAadhaar,
  maskEmail,
  maskPan,
  maskPhone,
  sanitizeSlug,
  saveProfileAndSyncPublic,
  type ReusableProfileFieldKey,
} from '../../lib/firestoreService';
import { sanitizeRichBioHtml } from '../../lib/richText';
import { getActiveStudioDraft, resolveEffectiveCardDesign } from '../../lib/studioDraft';
import {
  BELONGING_CATEGORY_OPTIONS,
  BLOOD_GROUP_OPTIONS,
  DEFAULT_VISIBILITY,
  INDIAN_STATES,
  PET_TYPE_OPTIONS,
  PROFILE_TYPE_OPTIONS,
  SOCIAL_PLATFORMS,
} from '../../lib/constants';
import type {
  CardDesignRecord,
  CustomFieldItem,
  CustomFieldType,
  IdDisplayMode,
  OrderRecord,
  PersonalInformation,
  ProfileRecord,
  ProfileType,
  SocialLinkItem,
  SocialPlatformId,
  VisibilitySettings,
} from '../../types';

function useActiveCustomerProfile() {
  const { userRecord } = useAuth();
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [activeProfile, setActiveProfile] = useState<ProfileRecord | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!userRecord) return;
    setLoading(true);
    try {
      const list = await getUserProfiles(userRecord.uid);
      setProfiles(list);
      const savedId =
        localStorage.getItem(`tapnex_active_profile_${userRecord.uid}`) ||
        localStorage.getItem(`tapcraft_active_profile_${userRecord.uid}`);
      const found = list.find((p) => p.profileId === savedId) || list[0] || null;
      setActiveProfile(found);
    } finally {
      setLoading(false);
    }
  }, [userRecord]);

  useEffect(() => {
    reload();
  }, [reload]);

  const selectProfile = (profileId: string) => {
    if (!userRecord) return;
    localStorage.setItem(`tapnex_active_profile_${userRecord.uid}`, profileId);
    const found = profiles.find((p) => p.profileId === profileId) || null;
    setActiveProfile(found);
  };

  return { profiles, activeProfile, setActiveProfile, selectProfile, loading, reload };
}

const WatermarkedProfileModal: React.FC<{
  open: boolean;
  onClose: () => void;
  profile: ProfileRecord;
  isPaid: boolean;
}> = ({ open, onClose, profile, isPaid }) => {
  if (!open) return null;
  const info = profile.personalInformation;
  const v = profile.visibilitySettings;
  const profileType: ProfileType = profile.profileType || 'adult';
  const effectiveLive = isPaid || profileType !== 'adult';
  const addressParts = [
    info.businessAddress || (profileType !== 'adult' ? info.personalAddress : ''),
    info.city,
    info.state,
    info.pinCode,
    info.country,
  ].filter(Boolean);
  const visibleSocials = (profile.socialLinks || []).filter((s) => {
    const explicitVis = v.socialLinks?.[s.id];
    return explicitVis !== undefined ? Boolean(explicitVis) : Boolean(s.enabled);
  });
  const visibleCustom = (profile.customFields || []).filter((cf) => cf.visible);
  const showWhatsappInConnect = Boolean(v.whatsapp && info.whatsapp);
  const cleanWaDigits = (info.whatsapp || '').replace(/[^0-9]/g, '');

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-3xl border border-[#E9E4F5] shadow-2xl">
        <ScreenProtectionShield
          active={!effectiveLive}
          watermarkLabel={
            effectiveLive ? `TAPNEX PROTECTED · /p/${profile.slug}` : 'TAPNEX PREVIEW · PAYMENT PENDING'
          }
        >
          {/* Diagonal Watermark Overlay when Payment is Pending */}
          {!effectiveLive && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-around overflow-hidden opacity-20"
            >
              {[0, 1, 2, 3].map((row) => (
                <div
                  key={row}
                  className="-rotate-24 font-display text-lg sm:text-xl font-extrabold tracking-widest text-slate-700 whitespace-nowrap"
                >
                  TAPNEX PREVIEW · PAYMENT PENDING
                </div>
              ))}
            </div>
          )}

          <div className="sticky top-0 z-40 bg-[#18122B] text-white px-5 py-4 flex items-center justify-between">
            {effectiveLive && !profile.adminDisabled ? (
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                <Check className="h-3.5 w-3.5" />
                <span>Live Profile Preview · Active &amp; Unlocked</span>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                <Lock className="h-3.5 w-3.5" />
                <span>{profile.adminDisabled ? 'Disabled by Admin' : 'Watermarked Preview (Unpaid)'}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              {effectiveLive && profile.isPublic && !profile.adminDisabled && (
                <a
                  href={`/p/${profile.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-medium text-white"
                >
                  <span>Open Live</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                aria-label="Close preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="relative z-10 p-6 space-y-5">
            {!effectiveLive && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                Phone number, email ID, direct actions, and live share URL remain masked/locked until card payment is confirmed or approved by an admin.
              </div>
            )}

            <div className="flex flex-col items-center text-center">
              {v.photo && info.photoDataUrl ? (
                <img
                  src={info.photoDataUrl}
                  alt={info.fullName || 'Preview'}
                  className="w-20 h-20 rounded-full object-cover border-2 border-slate-200 bg-transparent"
                />
              ) : (
                <div className="w-20 h-20 rounded-full bg-[#7C3AED] text-white flex items-center justify-center font-display text-xl font-bold">
                  {(info.fullName || 'T')[0].toUpperCase()}
                </div>
              )}
              {profileType !== 'adult' && (
                <div className="mt-2 text-[11px] font-semibold uppercase tracking-wider text-[#7C3AED]">
                  {PROFILE_TYPE_OPTIONS.find((o) => o.id === profileType)?.label} Safety Profile
                </div>
              )}
              {v.fullName && (
                <h3 className="mt-2 font-display text-xl font-bold text-[#18142C]">
                  {info.fullName || 'Your Name'}
                </h3>
              )}
              {profileType === 'adult' && (() => {
                const cleanJob = v.jobTitle ? (info.jobTitle || '').trim() : '';
                const cleanCompany = v.companyName ? (info.companyName || '').trim() : '';
                const cleanCategory = v.businessCategory ? (info.businessCategory || '').trim() : '';
                const showCompany =
                  Boolean(cleanCompany) &&
                  (!cleanCategory || cleanCompany.toLowerCase() !== cleanCategory.toLowerCase());
                const subtitle = [cleanJob, showCompany ? cleanCompany : ''].filter(Boolean).join(' · ');
                return (
                  <>
                    {subtitle && <p className="text-xs text-slate-600 mt-1">{subtitle}</p>}
                    {cleanCategory && (
                      <p className="mt-1 text-[11px] font-bold text-[#18142C]">{cleanCategory}</p>
                    )}
                  </>
                );
              })()}
              {profileType === 'kids' && (info.schoolOrClass || info.bloodGroup) && (
                <p className="text-xs text-slate-600 mt-1">
                  {[info.schoolOrClass, info.bloodGroup ? `Blood: ${info.bloodGroup}` : ''].filter(Boolean).join(' · ')}
                </p>
              )}
              {profileType === 'pets' && (info.petType || info.breed) && (
                <p className="text-xs text-slate-600 mt-1">
                  {[info.petType, info.breed, info.petColor].filter(Boolean).join(' · ')}
                </p>
              )}
              {profileType === 'belongings' && (info.itemCategory || info.brandModel) && (
                <p className="text-xs text-slate-600 mt-1">
                  {[
                    info.itemCategory === 'Other' && info.itemCategoryOther?.trim()
                      ? info.itemCategoryOther.trim()
                      : info.itemCategory,
                    info.brandModel,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {v.shortBio && info.shortBio && (
                <div
                  className="mt-2.5 w-full text-left text-justify text-xs text-slate-600 leading-relaxed [&_p]:my-1 [&_p]:text-justify [&_div]:text-justify"
                  dangerouslySetInnerHTML={{ __html: sanitizeRichBioHtml(info.shortBio) }}
                />
              )}
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl text-xs">
              {profileType === 'kids' && (v.parentContact ?? true) && info.parentName && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">Parent / Guardian</span>
                  <span className="font-semibold text-slate-800 text-right">
                    {info.parentName} {info.parentMobile ? `· ${info.parentMobile}` : ''}
                  </span>
                </div>
              )}
              {(profileType === 'pets' || profileType === 'belongings') && (v.ownerContact ?? true) && info.ownerName && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">Owner</span>
                  <span className="font-semibold text-slate-800 text-right">
                    {info.ownerName} {info.ownerMobile ? `· ${info.ownerMobile}` : ''}
                  </span>
                </div>
              )}
              {v.mobile && info.mobile && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">{effectiveLive ? 'Mobile' : 'Mobile (Masked)'}</span>
                  <span className="font-mono font-semibold text-slate-700 text-right">
                    {effectiveLive ? info.mobile : maskPhone(info.mobile)}
                  </span>
                </div>
              )}
              {(v.emergencyContact ?? true) && info.emergencyContactPhone && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-rose-600 font-medium">Emergency Contact</span>
                  <span className="font-mono font-semibold text-slate-700 text-right">
                    {info.emergencyContactName ? `${info.emergencyContactName} · ` : ''}
                    {effectiveLive ? info.emergencyContactPhone : maskPhone(info.emergencyContactPhone)}
                  </span>
                </div>
              )}
              {v.alternateMobile && info.alternateMobile && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">{effectiveLive ? 'Alternate Mobile' : 'Alternate Mobile (Masked)'}</span>
                  <span className="font-mono font-semibold text-slate-700 text-right">
                    {effectiveLive ? info.alternateMobile : maskPhone(info.alternateMobile)}
                  </span>
                </div>
              )}
              {v.email && info.email && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">{effectiveLive ? 'Email' : 'Email (Masked)'}</span>
                  <span className="font-mono font-semibold text-slate-700 truncate text-right">
                    {effectiveLive ? info.email : maskEmail(info.email)}
                  </span>
                </div>
              )}
              {v.alternateEmail && info.alternateEmail && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">{effectiveLive ? 'Alternate Email' : 'Alternate Email (Masked)'}</span>
                  <span className="font-mono font-semibold text-slate-700 truncate text-right">
                    {effectiveLive ? info.alternateEmail : maskEmail(info.alternateEmail)}
                  </span>
                </div>
              )}
              {profileType === 'adult' && v.website && info.website && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500">{effectiveLive ? 'Website' : 'Website (Masked)'}</span>
                  <span className="font-semibold text-slate-700 truncate text-right">
                    {effectiveLive ? info.website : '•••••.••'}
                  </span>
                </div>
              )}
              {(v.businessAddress || (profileType !== 'adult' && v.personalAddress)) && addressParts.length > 0 && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500 shrink-0">Address</span>
                  <span className="text-slate-600 text-right">
                    {effectiveLive ? addressParts.join(', ') : `${info.city || 'India'} (Address masked)`}
                  </span>
                </div>
              )}
              {profileType === 'adult' && v.personalAddress && info.personalAddress && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500 shrink-0">Personal Address</span>
                  <span className="text-slate-600 text-right">
                    {effectiveLive ? info.personalAddress : 'Personal address masked'}
                  </span>
                </div>
              )}
              {profileType === 'adult' && v.aadhaarNumber && info.aadhaarNumber && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500 shrink-0">
                    {effectiveLive && v.aadhaarDisplayMode === 'full'
                      ? 'Aadhaar Number'
                      : 'Aadhaar Number (Masked)'}
                  </span>
                  <span className="font-mono font-semibold text-slate-700 text-right">
                    {effectiveLive && v.aadhaarDisplayMode === 'full'
                      ? info.aadhaarNumber
                      : maskAadhaar(info.aadhaarNumber)}
                  </span>
                </div>
              )}
              {profileType === 'adult' && v.panNumber && info.panNumber && (
                <div className="px-4 py-3 flex justify-between gap-3">
                  <span className="text-slate-500 shrink-0">
                    {effectiveLive && v.panDisplayMode === 'full'
                      ? 'PAN Number'
                      : 'PAN Number (Masked)'}
                  </span>
                  <span className="font-mono font-semibold text-slate-700 text-right">
                    {effectiveLive && v.panDisplayMode === 'full'
                      ? info.panNumber
                      : maskPan(info.panNumber)}
                  </span>
                </div>
              )}
            </div>

            {(visibleSocials.length > 0 || showWhatsappInConnect) && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-2">Connect Online</div>
                <div className="grid grid-cols-2 gap-2">
                  {showWhatsappInConnect &&
                    (isPaid && cleanWaDigits ? (
                      <a
                        href={`https://wa.me/${cleanWaDigits}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                      >
                        <span className="truncate">WhatsApp</span>
                        <ExternalLink className="h-3 w-3 text-emerald-700 shrink-0 ml-1" />
                      </a>
                    ) : (
                      <div className="flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                        <span className="truncate">WhatsApp</span>
                        <Lock className="h-3 w-3 text-slate-400 shrink-0 ml-1" />
                      </div>
                    ))}
                  {visibleSocials.map((s) =>
                    isPaid ? (
                      <a
                        key={s.id}
                        href={s.url.startsWith('http') ? s.url : `https://${s.url}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-800 hover:bg-slate-100"
                      >
                        <span className="truncate">{s.label || s.platform}</span>
                        <ExternalLink className="h-3 w-3 text-slate-400 shrink-0 ml-1" />
                      </a>
                    ) : (
                      <div
                        key={s.id}
                        className="flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-500"
                      >
                        <span className="truncate">{s.label || s.platform}</span>
                        <Lock className="h-3 w-3 text-slate-400 shrink-0 ml-1" />
                      </div>
                    )
                  )}
                </div>
              </div>
            )}

            {visibleCustom.length > 0 && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-2">Additional Details</div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl text-xs">
                  {visibleCustom.map((cf) => (
                    <div key={cf.id} className="px-4 py-2.5 flex justify-between gap-3">
                      <span className="text-slate-500">{cf.label}</span>
                      <span className="font-medium text-slate-800 text-right">
                        {isPaid ? cf.value : '••••••'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <hr className="border-t border-[#E9E4F5]" />
            <div className="text-center text-xs text-slate-500">
              Get your portfolio at: <span className="font-semibold text-[#18142C]">tapnex.in</span>
            </div>
          </div>
        </ScreenProtectionShield>
      </div>
    </div>
  );
};

const REUSABLE_FIELD_OPTIONS: {
  key: ReusableProfileFieldKey;
  label: string;
}[] = [
  { key: 'address', label: 'Address (Street, City, State, PIN)' },
  { key: 'emergencyContact', label: 'Emergency Contact Details' },
  { key: 'parentContact', label: 'Parent / Guardian Contact' },
  { key: 'ownerContact', label: 'Owner Name & Contact' },
  { key: 'mobile', label: 'Mobile & WhatsApp Number' },
  { key: 'alternateMobile', label: 'Alternate Mobile Number' },
  { key: 'email', label: 'Email Address' },
  { key: 'website', label: 'Website' },
];

const CreateDigitalProfileModal: React.FC<{
  open: boolean;
  onClose: () => void;
  profilesCount: number;
  existingProfiles?: ProfileRecord[];
  initialProfileType?: ProfileType;
  onCreated: (created: ProfileRecord) => Promise<void> | void;
}> = ({ open, onClose, profilesCount, existingProfiles = [], initialProfileType = 'adult', onCreated }) => {
  const { userRecord } = useAuth();
  const { notify } = useToast();
  const [profileType, setProfileType] = useState<ProfileType>(initialProfileType);
  const [newLabel, setNewLabel] = useState('');
  const [subjectName, setSubjectName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState('');
  const [pendingPhotoSrc, setPendingPhotoSrc] = useState('');
  const [photoCropOpen, setPhotoCropOpen] = useState(false);
  const [reuseFromId, setReuseFromId] = useState<string>('');
  const [reuseSelection, setReuseSelection] = useState<Partial<Record<ReusableProfileFieldKey, boolean>>>({
    address: true,
    emergencyContact: true,
    parentContact: true,
    ownerContact: true,
    mobile: true,
    email: false,
    alternateMobile: false,
    website: false,
  });
  const [modalSlugStatus, setModalSlugStatus] = useState<'idle' | 'available' | 'taken'>('idle');
  const [creatingProfile, setCreatingProfile] = useState(false);

  useEffect(() => {
    if (open) {
      const startType: ProfileType = initialProfileType || 'adult';
      const defOption = PROFILE_TYPE_OPTIONS.find((o) => o.id === startType) || PROFILE_TYPE_OPTIONS[0];
      setProfileType(startType);
      setNewLabel(profilesCount === 0 || startType !== 'adult' ? defOption.defaultLabel : '');
      setSubjectName('');
      setNewSlug(
        generateAutoProfileSlug(
          startType === 'adult' ? userRecord?.displayName || 'profile' : defOption.id
        )
      );
      setPhotoDataUrl('');
      setPendingPhotoSrc('');
      setReuseFromId('');
      setModalSlugStatus('idle');
    }
  }, [open, profilesCount, initialProfileType, userRecord?.displayName]);

  if (!open) return null;

  const currentTypeOption =
    PROFILE_TYPE_OPTIONS.find((o) => o.id === profileType) || PROFILE_TYPE_OPTIONS[0];

  const handleTypeChange = (nextType: ProfileType) => {
    const prevDef = PROFILE_TYPE_OPTIONS.find((o) => o.id === profileType)?.defaultLabel;
    const nextOpt = PROFILE_TYPE_OPTIONS.find((o) => o.id === nextType)!;
    setProfileType(nextType);
    if (!newLabel || newLabel === prevDef) {
      setNewLabel(nextOpt.defaultLabel);
    }
    setNewSlug(generateAutoProfileSlug(subjectName || nextOpt.id));
    setModalSlugStatus('idle');
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rawDataUrl = await readImageFileAsDataUrl(file);
      const autoFitted = await autoFitImageToSquareDataUrl(rawDataUrl);
      setPhotoDataUrl(autoFitted);
      setPendingPhotoSrc(rawDataUrl);
      setPhotoCropOpen(true);
    } catch {
      notify('Upload failed', 'Could not read selected image file.', 'error');
    }
  };

  const handleCheckModalSlug = async () => {
    const clean = sanitizeSlug(newSlug);
    setNewSlug(clean);
    if (clean.length < 3) {
      setModalSlugStatus('taken');
      return;
    }
    const ok = await isSlugAvailable(clean);
    setModalSlugStatus(ok ? 'available' : 'taken');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userRecord) return;
    if (!subjectName.trim()) {
      notify('Name required', `Please enter the ${currentTypeOption.nameLabel}.`, 'error');
      return;
    }
    if (!photoDataUrl) {
      notify(
        'Photo required',
        'Please upload a profile photo before creating this digital profile.',
        'error'
      );
      return;
    }

    const labelToUse = newLabel.trim() || `${subjectName.trim()} (${currentTypeOption.label})`;
    setCreatingProfile(true);
    try {
      let cleanSlug = sanitizeSlug(newSlug);
      if (cleanSlug.length < 3 || !(await isSlugAvailable(cleanSlug))) {
        cleanSlug = await ensureUniqueAutoProfileSlug(subjectName || labelToUse);
      }

      const sourceProfile = existingProfiles.find((p) => p.profileId === reuseFromId);
      const copiedFields: Partial<PersonalInformation> = sourceProfile
        ? copyProfileFieldsBySelection(sourceProfile.personalInformation, reuseSelection)
        : {};

      const baseInfo: Partial<PersonalInformation> = {
        ...copiedFields,
        fullName: subjectName.trim(),
        photoDataUrl,
        ...(profileType === 'adult' && !copiedFields.email ? { email: userRecord.email || '' } : {}),
      };

      const created = await createAdditionalProfile(
        userRecord.uid,
        labelToUse,
        cleanSlug,
        baseInfo,
        profileType
      );
      localStorage.setItem(`tapnex_active_profile_${userRecord.uid}`, created.profileId);
      onClose();
      await onCreated(created);
    } catch (err) {
      notify('Unable to create profile', err instanceof Error ? err.message : 'Please try again.', 'error');
    } finally {
      setCreatingProfile(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
      >
        <form
          onSubmit={handleSubmit}
          className="w-full max-w-lg max-h-[92vh] flex flex-col bg-white rounded-2xl border border-[#E9E4F5] shadow-2xl overflow-hidden"
        >
          <div className="px-6 py-4 bg-[#18122B] text-white flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <Plus className="h-4 w-4 text-[#C4B5FD]" />
              <h3 className="font-display font-bold text-base">Create New Digital Profile</h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
              aria-label="Close modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-6 space-y-4 overflow-y-auto">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Who is this profile for? *
              </label>
              <select
                value={profileType}
                onChange={(e) => handleTypeChange(e.target.value as ProfileType)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-semibold text-[#18142C] bg-white"
              >
                {PROFILE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} — {opt.description}
                  </option>
                ))}
              </select>
            </div>

            {/* Mandatory Photo Upload */}
            <div className="p-3.5 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] flex items-center gap-4">
              {photoDataUrl ? (
                <img
                  src={photoDataUrl}
                  alt="Profile preview"
                  className="w-16 h-16 rounded-full object-cover border-2 border-white shadow-xs shrink-0"
                />
              ) : (
                <div className="w-16 h-16 rounded-full bg-[#F3EEFF] text-[#6D28D9] flex items-center justify-center text-xs font-semibold shrink-0">
                  Photo *
                </div>
              )}
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-[#18142C]">
                  Profile Photo <span className="text-rose-600">* Required</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Upload a clear photo for this {currentTypeOption.label.toLowerCase()} profile.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#18142C] text-white text-xs font-semibold hover:bg-[#2A2048] cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{photoDataUrl ? 'Change Photo' : 'Upload Photo'}</span>
                    <input type="file" accept="image/*" onChange={handlePhotoSelect} className="hidden" />
                  </label>
                  {photoDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setPendingPhotoSrc(photoDataUrl);
                        setPhotoCropOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Crop / Frame
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {currentTypeOption.nameLabel} *
                </label>
                <input
                  type="text"
                  required
                  value={subjectName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSubjectName(val);
                  }}
                  placeholder={`Enter ${currentTypeOption.nameLabel.toLowerCase()}`}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Profile Label *
                </label>
                <input
                  type="text"
                  required
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder={currentTypeOption.defaultLabel}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Public Shareable Profile Slug (Auto-Generated)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setNewSlug(generateAutoProfileSlug(subjectName || profileType));
                    setModalSlugStatus('idle');
                  }}
                  className="text-[11px] font-semibold text-[#7C3AED] hover:underline"
                >
                  Auto-Generate New
                </button>
              </div>
              <div className="flex gap-2">
                <div className="flex flex-1 items-center border border-slate-300 rounded-lg overflow-hidden bg-slate-50">
                  <span className="px-2.5 text-xs font-mono text-slate-500 border-r border-slate-200 py-2">
                    /p/
                  </span>
                  <input
                    type="text"
                    required
                    value={newSlug}
                    onChange={(e) => {
                      setNewSlug(e.target.value.toLowerCase());
                      setModalSlugStatus('idle');
                    }}
                    className="flex-1 px-3 py-2 bg-white text-sm font-mono focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleCheckModalSlug}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Check
                </button>
              </div>
              {modalSlugStatus === 'available' && (
                <p className="mt-1 text-xs text-emerald-700 font-medium">Slug is available!</p>
              )}
              {modalSlugStatus === 'taken' && (
                <p className="mt-1 text-xs text-rose-700 font-medium">
                  Slug unavailable or shorter than 3 characters.
                </p>
              )}
            </div>

            {/* Family Profiles – Reuse Existing Information */}
            {existingProfiles.length > 0 && (
              <div className="p-4 rounded-xl border border-[#DDD6FE] bg-[#F3EEFF]/60 space-y-3">
                <div>
                  <div className="text-xs font-bold text-[#18142C]">
                    Reuse Details from Existing Profile (Family / Quick Fill)
                  </div>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Copy selected contact, address, or emergency details into this new independent profile.
                  </p>
                </div>
                <select
                  value={reuseFromId}
                  onChange={(e) => setReuseFromId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  <option value="">Start blank (do not copy from another profile)</option>
                  {existingProfiles.map((p) => (
                    <option key={p.profileId} value={p.profileId}>
                      Copy from: {p.profileLabel || p.personalInformation.fullName || p.slug}
                    </option>
                  ))}
                </select>

                {reuseFromId && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                    {REUSABLE_FIELD_OPTIONS.map((opt) => (
                      <label
                        key={opt.key}
                        className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(reuseSelection[opt.key])}
                          onChange={(e) =>
                            setReuseSelection((prev) => ({
                              ...prev,
                              [opt.key]: e.target.checked,
                            }))
                          }
                          className="h-3.5 w-3.5 accent-[#7C3AED] rounded"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingProfile}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-semibold disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{creatingProfile ? 'Creating Profile...' : 'Create Profile'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
      <ProfilePhotoEditorModal
        open={photoCropOpen}
        imageSrc={pendingPhotoSrc || photoDataUrl}
        onClose={() => setPhotoCropOpen(false)}
        onSave={(croppedUrl) => setPhotoDataUrl(croppedUrl)}
      />
    </>
  );
};

// 1. Customer Overview
export const CustomerOverviewPage: React.FC = () => {
  const { userRecord, appSettings } = useAuth();
  const { notify, confirmAction } = useToast();
  const navigate = useNavigate();
  const { profiles, activeProfile, selectProfile, loading, reload } = useActiveCustomerProfile();
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [designs, setDesigns] = useState<CardDesignRecord[]>([]);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [createProfileType, setCreateProfileType] = useState<ProfileType>('adult');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [cardPreviewOpen, setCardPreviewOpen] = useState(false);

  const [deletingProfileId, setDeletingProfileId] = useState<string | null>(null);

  useEffect(() => {
    if (activeProfile?.profileType) {
      setCreateProfileType(activeProfile.profileType);
    }
  }, [activeProfile?.profileId, activeProfile?.profileType]);

  useEffect(() => {
    if (!userRecord) return;
    Promise.all([getCustomerOrders(userRecord.uid), getUserDesigns(userRecord.uid)]).then(([o, d]) => {
      setOrders(o);
      setDesigns(d);
    });
  }, [userRecord]);

  const completion = calculateProfileCompletion(activeProfile);
  const savedProfileDesign =
    (activeProfile && designs.find((d) => d.profileId === activeProfile.profileId)) || designs[0] || null;
  const localStudioDraft =
    activeProfile && userRecord ? getActiveStudioDraft(userRecord.uid, activeProfile.profileId) : null;
  const activeDesign =
    activeProfile && userRecord
      ? resolveEffectiveCardDesign({
          savedDesign: savedProfileDesign,
          savedTimestampMs:
            extractTimestampMs(savedProfileDesign?.updatedAt) ||
            extractTimestampMs(savedProfileDesign?.createdAt),
          localDraft: localStudioDraft,
          uid: userRecord.uid,
          profileId: activeProfile.profileId,
        })
      : savedProfileDesign;
  const hasPaid =
    isOrderPaymentConfirmed(orders, activeProfile?.profileId, activeProfile?.slug) ||
    Boolean(activeProfile?.adminApproved) ||
    Boolean(activeProfile?.paymentConfirmed) ||
    Boolean(activeProfile && activeProfile.profileType && activeProfile.profileType !== 'adult');
  const isDisabledByAdmin = Boolean(activeProfile?.adminDisabled);
  const publicUrl =
    activeProfile && hasPaid && activeProfile.isPublic && !isDisabledByAdmin
      ? `${window.location.origin}/p/${activeProfile.slug}`
      : '';

  const openAddProfileModal = () => {
    setAddModalOpen(true);
  };

  const handleDeleteProfile = async (target: ProfileRecord) => {
    if (!userRecord || deletingProfileId) return;
    const ok = await confirmAction({
      title: 'Delete Digital Profile',
      message: `Are you sure you want to permanently delete "${target.profileLabel || target.slug}"? This removes both your private profile and public link.`,
      destructive: true,
      confirmLabel: 'Delete Profile',
    });
    if (!ok) return;
    setDeletingProfileId(target.profileId);
    try {
      await deleteDigitalProfile({
        profile: target,
        actor: { uid: userRecord.uid, email: userRecord.email, role: userRecord.role },
      });
      notify('Digital profile deleted', target.profileLabel || target.slug, 'success');
      await reload();
    } finally {
      setDeletingProfileId(null);
    }
  };

  const handleCopyPublicUrl = async (urlToCopy: string) => {
    if (!urlToCopy) return;
    await navigator.clipboard.writeText(urlToCopy);
    notify('Copied public URL', urlToCopy, 'success');
  };

  return (
    <PortalLayout portal="customer" title="Customer Overview">
      <CustomerOverviewDashboard
        loading={loading}
        profiles={profiles}
        activeProfile={activeProfile}
        orders={orders}
        designs={designs}
        activeDesign={activeDesign}
        completion={completion}
        hasPaid={hasPaid}
        isDisabledByAdmin={isDisabledByAdmin}
        publicUrl={publicUrl}
        multipleProfilesEnabled={appSettings.multipleProfilesEnabled}
        createProfileType={createProfileType}
        deletingProfileId={deletingProfileId}
        onChangeCreateProfileType={setCreateProfileType}
        onOpenCreateModal={openAddProfileModal}
        onSelectProfile={selectProfile}
        onOpenPreview={() => setPreviewOpen(true)}
        onOpenCardPreview={() => setCardPreviewOpen(true)}
        onEditProfile={() => navigate('/dashboard/profile')}
        onControlVisibility={() => navigate('/dashboard/visibility')}
        onCopyUrl={handleCopyPublicUrl}
        onDeleteProfile={handleDeleteProfile}
      />

      <CreateDigitalProfileModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        profilesCount={profiles.length}
        existingProfiles={profiles}
        initialProfileType={createProfileType}
        onCreated={async (created) => {
          await reload();
          notify('Digital profile created', `Now editing "${created.profileLabel}" — fill in your details below.`, 'success');
          navigate('/dashboard/profile');
        }}
      />

      {activeProfile && (
        <WatermarkedProfileModal
          open={previewOpen}
          onClose={() => setPreviewOpen(false)}
          profile={activeProfile}
          isPaid={hasPaid}
        />
      )}

      {activeDesign && (
        <CardDesignPreviewModal
          open={cardPreviewOpen}
          onClose={() => setCardPreviewOpen(false)}
          title="Your Customized Card Design"
          subtitle={`${activeDesign.dimensions} · ${activeDesign.approved ? 'Approved' : 'Draft'}`}
          frontDesign={activeDesign.frontDesign}
          backDesign={activeDesign.backDesign}
          orientation={activeDesign.cardOrientation}
          sizingMode={activeDesign.sizingMode}
          customWidthPx={activeDesign.customWidthPx}
          customHeightPx={activeDesign.customHeightPx}
          includeFrontSide={activeDesign.includeFrontSide !== false}
          includeBackSide={activeDesign.includeBackSide !== false}
          personalInfo={activeProfile?.personalInformation || {}}
          onEditClick={() => navigate('/dashboard/card-design')}
        />
      )}
    </PortalLayout>
  );
};

// Shared Grouped Sub-Navigation + Profile Switcher Dropdown + Profile Type + Create Profile CTA for Customer Profile Hub
const CustomerProfileHubHeader: React.FC<{
  activeTab: 'profile' | 'social' | 'custom' | 'visibility';
  profiles: ProfileRecord[];
  activeProfile: ProfileRecord | null;
  onSelectProfile: (profileId: string) => void;
  selectedProfileType?: ProfileType;
  onChangeProfileType?: (type: ProfileType) => void;
  onOpenCreateModal?: () => void;
  canCreateProfile?: boolean;
}> = ({
  activeTab,
  profiles,
  activeProfile,
  onSelectProfile,
  selectedProfileType = 'adult',
  onChangeProfileType,
  onOpenCreateModal,
  canCreateProfile = true,
}) => {
  const tabs: {
    id: 'profile' | 'social' | 'custom' | 'visibility';
    label: string;
    subtitle: string;
    to: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'profile',
      label: 'Profile Info',
      subtitle: 'Photo, bio & contact details',
      to: '/dashboard/profile',
      icon: <UserCheck className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'social',
      label: 'Social Links',
      subtitle: 'WhatsApp, LinkedIn & URLs',
      to: '/dashboard/social-links',
      icon: <Share2 className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'custom',
      label: 'Custom Fields',
      subtitle: 'Add extra profile entries',
      to: '/dashboard/custom-fields',
      icon: <ListPlus className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'visibility',
      label: 'Public Profile Settings',
      subtitle: 'Privacy, visibility & preview',
      to: '/dashboard/visibility',
      icon: <Eye className="h-4 w-4 shrink-0" />,
    },
  ];

  return (
    <div className="bg-white border border-[#E9E4F5] rounded-2xl p-4 sm:p-5 mb-6 space-y-4">
      {/* Row 1: Active Profile Switcher & Create Profile Action */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          {profiles.length > 0 && activeProfile ? (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <label
                htmlFor="profile-switcher-select"
                className="text-xs font-semibold text-slate-600 whitespace-nowrap"
              >
                Active Profile:
              </label>
              <select
                id="profile-switcher-select"
                value={activeProfile.profileId}
                onChange={(e) => onSelectProfile(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C] min-w-[220px] max-w-full sm:max-w-xs"
              >
                {profiles.map((p) => (
                  <option key={p.profileId} value={p.profileId}>
                    {p.profileLabel || p.personalInformation.fullName || p.slug} (/p/{p.slug})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="text-xs font-medium text-slate-500">
              Select a section below to fill out your digital profile.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onOpenCreateModal && (canCreateProfile || profiles.length === 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {onChangeProfileType && (
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="hub-profile-type-select"
                    className="text-xs font-semibold text-slate-600 whitespace-nowrap"
                  >
                    Profile Type:
                  </label>
                  <select
                    id="hub-profile-type-select"
                    value={selectedProfileType}
                    onChange={(e) => onChangeProfileType(e.target.value as ProfileType)}
                    className="px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C]"
                  >
                    {PROFILE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button
                type="button"
                onClick={onOpenCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-semibold shadow-xs whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create Digital Profile</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Dedicated Full-Width Section Menu */}
      <nav
        aria-label="Profile entry sections"
        className="pt-3.5 border-t border-[#E9E4F5] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <Link
              key={tab.id}
              to={tab.to}
              aria-current={isActive ? 'page' : undefined}
              className={`group flex items-center gap-3 px-3.5 py-2.5 rounded-xl border transition-colors min-h-[52px] ${
                isActive
                  ? 'bg-[#18142C] text-white border-[#18142C] shadow-xs'
                  : 'bg-[#FAF9FE] text-slate-700 border-[#E9E4F5] hover:bg-[#F3EEFF]/60 hover:border-[#C4B5FD] hover:text-[#18142C]'
              }`}
            >
              <span
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                  isActive
                    ? 'bg-white/15 text-[#A5F3FC]'
                    : 'bg-white text-[#7C3AED] border border-[#E9E4F5] group-hover:border-[#C4B5FD]'
                }`}
              >
                {tab.icon}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold truncate leading-tight">{tab.label}</div>
                <div
                  className={`text-[11px] truncate mt-0.5 leading-tight ${
                    isActive ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {tab.subtitle}
                </div>
              </div>
            </Link>
          );
        })}
      </nav>
    </div>
  );
};

// 2. My Profile (Personal Information + Slug)
export const CustomerProfilePage: React.FC = () => {
  const navigate = useNavigate();
  const { userRecord, appSettings } = useAuth();
  const { profiles, activeProfile, setActiveProfile, selectProfile, loading, reload } = useActiveCustomerProfile();
  const { notify, confirmAction } = useToast();
  const [slugInput, setSlugInput] = useState('');
  const [previousSlug, setPreviousSlug] = useState('');
  const [slugStatus, setSlugStatus] = useState<'idle' | 'available' | 'taken'>('idle');
  const [saving, setSaving] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createProfileType, setCreateProfileType] = useState<ProfileType>('adult');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [photoEditorOpen, setPhotoEditorOpen] = useState(false);
  const [pendingPhotoSrc, setPendingPhotoSrc] = useState('');
  const [sameWhatsappAsMobile, setSameWhatsappAsMobile] = useState(false);
  const [samePersonalAsBusiness, setSamePersonalAsBusiness] = useState(false);

  useEffect(() => {
    if (!userRecord) return;
    getCustomerOrders(userRecord.uid).then(setOrders);
  }, [userRecord]);

  useEffect(() => {
    if (activeProfile) {
      setCreateProfileType(activeProfile.profileType || 'adult');
      setSlugInput(activeProfile.slug);
      setPreviousSlug(activeProfile.slug);
      const pi = activeProfile.personalInformation;
      setSameWhatsappAsMobile(Boolean(pi.mobile && pi.whatsapp === pi.mobile));
      setSamePersonalAsBusiness(Boolean(pi.businessAddress && pi.personalAddress === pi.businessAddress));
    }
  }, [activeProfile?.profileId]);

  const updateInfo = (field: keyof ProfileRecord['personalInformation'], value: string) => {
    if (!activeProfile) return;
    const nextPersonalInfo = {
      ...activeProfile.personalInformation,
      [field]: value,
      ...(field === 'mobile' && sameWhatsappAsMobile ? { whatsapp: value } : {}),
      ...(field === 'businessAddress' && samePersonalAsBusiness ? { personalAddress: value } : {}),
    };
    setActiveProfile({
      ...activeProfile,
      personalInformation: nextPersonalInfo,
    });
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeProfile) return;
    try {
      const rawDataUrl = await readImageFileAsDataUrl(file);
      const autoFitted = await autoFitImageToSquareDataUrl(rawDataUrl);
      updateInfo('photoDataUrl', autoFitted);
      setPendingPhotoSrc(rawDataUrl);
      setPhotoEditorOpen(true);
    } catch {
      notify('Upload failed', 'Could not read image file.', 'error');
    }
  };

  const handleCheckSlug = async () => {
    if (!activeProfile) return;
    const clean = sanitizeSlug(slugInput);
    setSlugInput(clean);
    const ok = await isSlugAvailable(clean, activeProfile.profileId);
    setSlugStatus(ok ? 'available' : 'taken');
  };

  const saveCurrentProfile = async (redirectToStudio = false): Promise<boolean> => {
    if (!activeProfile) return false;
    const profType = activeProfile.profileType || 'adult';
    if ((profType === 'adult' || profType === 'kids') && !activeProfile.personalInformation.photoDataUrl) {
      notify(
        'Profile photo required',
        'Please upload a profile photo before saving this digital profile.',
        'error'
      );
      return false;
    }
    if (
      profType === 'belongings' &&
      activeProfile.personalInformation.itemCategory === 'Other' &&
      !activeProfile.personalInformation.itemCategoryOther?.trim()
    ) {
      notify(
        'Other item description required',
        'Please describe what the Other item is before saving.',
        'error'
      );
      return false;
    }
    const cleanSlug = sanitizeSlug(slugInput);
    if (cleanSlug.length < 3) {
      notify('Invalid slug', 'Public URL slug must be at least 3 characters.', 'error');
      return false;
    }
    setSaving(true);
    try {
      const available = await isSlugAvailable(cleanSlug, activeProfile.profileId);
      if (!available) {
        setSlugStatus('taken');
        notify('Slug unavailable', 'Please choose another unique profile slug.', 'error');
        setSaving(false);
        return false;
      }
      const pi = activeProfile.personalInformation;
      const itemSignal = `${pi.itemCategory || ''} ${pi.itemCategoryOther || ''} ${activeProfile.profileLabel || ''} ${pi.fullName || ''}`.toLowerCase();
      const petSignal = `${pi.petType || ''} ${activeProfile.profileLabel || ''} ${pi.fullName || ''}`.toLowerCase();
      const autoMatchedTemplate =
        profType === 'belongings' &&
        (itemSignal.includes('helmet') || itemSignal.includes('bike') || itemSignal.includes('motorcycle'))
          ? 'belongings-helmet-sticker-round'
          : profType === 'pets' && (!pi.petType || petSignal.includes('dog') || petSignal.includes('puppy'))
            ? 'pet-dog-tag-classic'
            : activeProfile.selectedTemplate;

      const nextProfile: ProfileRecord = {
        ...activeProfile,
        slug: cleanSlug,
        ...(autoMatchedTemplate ? { selectedTemplate: autoMatchedTemplate } : {}),
      };
      await saveProfileAndSyncPublic(nextProfile, previousSlug);
      setActiveProfile(nextProfile);
      setPreviousSlug(cleanSlug);
      setSlugStatus('available');
      if (userRecord) {
        localStorage.setItem(`tapnex_active_profile_${userRecord.uid}`, nextProfile.profileId);
        if (autoMatchedTemplate && autoMatchedTemplate !== activeProfile.selectedTemplate) {
          localStorage.removeItem(`tapnex_studio_draft_${userRecord.uid}_${nextProfile.profileId}`);
        }
      }
      if (redirectToStudio) {
        notify('Profile saved', 'Opening Card Design Studio with your pre-filled template.', 'success');
        navigate('/dashboard/card-design');
      } else {
        notify('Profile saved', 'Your digital profile and public link are updated.', 'success');
      }
      return true;
    } catch (err) {
      notify('Save failed', err instanceof Error ? err.message : 'Unable to save profile.', 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveCurrentProfile(false);
  };

  if (loading) {
    return (
      <PortalLayout portal="customer" title="My Profile">
        <div className="h-64 bg-slate-200 rounded-2xl animate-pulse" />
      </PortalLayout>
    );
  }

  if (!activeProfile) {
    return (
      <PortalLayout portal="customer" title="My Profile">
        <CustomerProfileHubHeader
          activeTab="profile"
          profiles={profiles}
          activeProfile={null}
          onSelectProfile={selectProfile}
          selectedProfileType={createProfileType}
          onChangeProfileType={setCreateProfileType}
          onOpenCreateModal={() => setCreateModalOpen(true)}
          canCreateProfile
        />
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-10 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#F3EEFF] text-[#7C3AED] flex items-center justify-center mx-auto">
            <UserCheck className="h-7 w-7" />
          </div>
          <div>
            <h2 className="font-display text-lg font-bold text-[#18142C]">Create Your Digital Profile</h2>
            <p className="text-sm text-slate-600 mt-1 max-w-md mx-auto">
              Select a profile type first, then click Create Digital Profile for Adult, Kids, Pets, or Personal Belongings.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <div className="flex items-center gap-2">
              <label htmlFor="empty-profile-type-select" className="text-xs font-semibold text-slate-600">
                Profile Type:
              </label>
              <select
                id="empty-profile-type-select"
                value={createProfileType}
                onChange={(e) => setCreateProfileType(e.target.value as ProfileType)}
                className="px-3 py-2.5 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C]"
              >
                {PROFILE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-sm font-semibold shadow-sm"
            >
              <Plus className="h-4 w-4" />
              <span>Create Digital Profile</span>
            </button>
            <Link
              to="/dashboard"
              className="px-5 py-3 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Go to Overview
            </Link>
          </div>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async (created) => {
            await reload();
            notify('Digital profile created', `Now editing "${created.profileLabel}".`, 'success');
          }}
        />
      </PortalLayout>
    );
  }

  const info = activeProfile.personalInformation;
  const activeProfileType: ProfileType = activeProfile.profileType || 'adult';
  const activeTypeOption =
    PROFILE_TYPE_OPTIONS.find((o) => o.id === activeProfileType) || PROFILE_TYPE_OPTIONS[0];
  const hasPaid =
    isOrderPaymentConfirmed(orders, activeProfile.profileId, activeProfile.slug) ||
    Boolean(activeProfile.adminApproved) ||
    Boolean(activeProfile.paymentConfirmed) ||
    activeProfileType !== 'adult';
  const isDisabledByAdmin = Boolean(activeProfile.adminDisabled);

  const handleDeleteCurrentProfile = async () => {
    if (!userRecord) return;
    const ok = await confirmAction({
      title: 'Delete Digital Profile',
      message: `Permanently delete "${activeProfile.profileLabel || activeProfile.slug}"?`,
      destructive: true,
      confirmLabel: 'Delete Profile',
    });
    if (!ok) return;
    await deleteDigitalProfile({
      profile: activeProfile,
      actor: { uid: userRecord.uid, email: userRecord.email, role: userRecord.role },
    });
    notify('Profile deleted', 'Your digital profile has been removed.', 'success');
    await reload();
  };

  return (
    <PortalLayout portal="customer" title="My Profile & Visibility">
      <CustomerProfileHubHeader
        activeTab="profile"
        profiles={profiles}
        activeProfile={activeProfile}
        onSelectProfile={selectProfile}
        selectedProfileType={createProfileType}
        onChangeProfileType={setCreateProfileType}
        onOpenCreateModal={() => setCreateModalOpen(true)}
        canCreateProfile={appSettings.multipleProfilesEnabled}
      />

      {isDisabledByAdmin && (
        <div className="mb-5 p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-center gap-2.5">
          <Lock className="h-4 w-4 text-rose-600 shrink-0" />
          <span>
            <strong>Link Disabled by Administrator:</strong> Your public profile URL is currently deactivated by an admin or superadmin. Please contact support if you believe this is an error.
          </span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Profile Photo & Slug */}
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#F0ECF9]">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#7C3AED]">
                {activeTypeOption.label} Profile
              </span>
              <h2 className="font-display text-base font-bold text-[#18142C]">
                {activeProfile.profileLabel || activeTypeOption.defaultLabel}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">Profile Type:</label>
              <select
                value={activeProfileType}
                onChange={(e) =>
                  setActiveProfile({
                    ...activeProfile,
                    profileType: e.target.value as ProfileType,
                  })
                }
                className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold bg-white text-[#18142C]"
              >
                {PROFILE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-5">
            {info.photoDataUrl ? (
              <img
                src={info.photoDataUrl}
                alt="Profile"
                className="w-20 h-20 rounded-full object-cover border border-[#E9E4F5] bg-transparent"
              />
            ) : (
              <div className="w-20 h-20 rounded-full bg-[#7C3AED] text-white flex items-center justify-center font-display text-2xl font-bold">
                {(info.fullName || 'T')[0]}
              </div>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  <span>
                    {info.photoDataUrl
                      ? 'Replace Photo'
                      : activeProfileType === 'adult' || activeProfileType === 'kids'
                        ? 'Upload Profile Photo * Required'
                        : 'Upload Photo (Optional)'}
                  </span>
                  <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                </label>
                {info.photoDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setPendingPhotoSrc(info.photoDataUrl || '');
                      setPhotoEditorOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#DDD6FE] bg-[#F3EEFF] text-xs font-semibold text-[#6D28D9] hover:bg-[#EDE7FF]"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Edit / Crop &amp; Resize Photo</span>
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">
                {activeProfileType === 'adult' || activeProfileType === 'kids' ? (
                  <strong className="text-rose-600">* Photo required. </strong>
                ) : (
                  <strong className="text-slate-600">Optional photo. </strong>
                )}
                Auto-fits cleanly and preserves transparent PNG backgrounds.
              </p>
            </div>
          </div>

          <div className="pt-5 border-t border-slate-100 space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Unique Public Profile URL Slug
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="flex flex-1 items-center border border-slate-300 rounded-lg overflow-hidden bg-slate-50">
                  <span className="px-3 text-xs font-mono text-slate-500 border-r border-slate-200 py-2.5">
                    {window.location.origin}/p/
                  </span>
                  <input
                    type="text"
                    value={slugInput}
                    onChange={(e) => {
                      setSlugInput(e.target.value.toLowerCase());
                      setSlugStatus('idle');
                    }}
                    className="flex-1 px-3 py-2 bg-white text-sm font-mono focus:outline-none"
                    placeholder="tpnx-profile"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleCheckSlug}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Check Availability
                </button>
              </div>
              {slugStatus === 'available' && (
                <p className="mt-1.5 text-xs text-emerald-700 font-medium">Slug is available.</p>
              )}
              {slugStatus === 'taken' && (
                <p className="mt-1.5 text-xs text-rose-700 font-medium">Slug is already registered to another profile.</p>
              )}
            </div>

            {/* Public Profile Link & Payment Lock Banner */}
            <div
              className={`relative overflow-hidden rounded-xl border p-4 ${
                hasPaid && !isDisabledByAdmin && activeProfile.isPublic
                  ? 'border-emerald-200 bg-emerald-50/60'
                  : 'border-amber-200 bg-amber-50/70'
              }`}
            >
              {!hasPaid && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.09] -rotate-6 font-display font-extrabold text-xl tracking-widest text-amber-900 select-none"
                >
                  PAYMENT PENDING · LINK MASKED
                </div>
              )}
              <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#18142C] flex items-center gap-1.5">
                    {hasPaid && !isDisabledByAdmin ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Public Profile Link (Active &amp; Unlocked — No Login Needed)</span>
                      </>
                    ) : (
                      <>
                        <Lock className="h-3.5 w-3.5 text-amber-600" />
                        <span>
                          {isDisabledByAdmin
                            ? 'Public Profile Link (Disabled by Admin)'
                            : 'Public Profile Link (Masked Until Payment Completed)'}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-xs select-none">
                    {hasPaid && !isDisabledByAdmin && activeProfile.isPublic ? (
                      <a
                        href={`/p/${activeProfile.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#7C3AED] hover:underline break-all"
                      >
                        {window.location.origin}/p/{activeProfile.slug}
                      </a>
                    ) : (
                      <span className="inline-block px-2 py-0.5 rounded bg-white/80 border border-amber-300 text-slate-500 blur-[1.5px]">
                        {window.location.origin}/p/••••••••••••
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {hasPaid && !isDisabledByAdmin && activeProfile.isPublic ? (
                    <button
                      type="button"
                      onClick={async () => {
                        const url = `${window.location.origin}/p/${activeProfile.slug}`;
                        await navigator.clipboard.writeText(url);
                        notify('Public URL copied', url, 'success');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-emerald-300 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Live Link</span>
                    </button>
                  ) : !hasPaid && !isDisabledByAdmin ? (
                    <Link
                      to="/dashboard/card-design"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#18142C] hover:bg-[#2A2048] text-white text-xs font-semibold"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      <span>Order Card &amp; Pay</span>
                    </Link>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Dynamic Profile Fields Based on Profile Type */}
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Profile Label</label>
            <input
              type="text"
              value={activeProfile.profileLabel || ''}
              onChange={(e) => setActiveProfile({ ...activeProfile, profileLabel: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
              placeholder={activeTypeOption.defaultLabel}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {activeTypeOption.nameLabel} *
            </label>
            <input
              type="text"
              required
              value={info.fullName}
              onChange={(e) => updateInfo('fullName', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          {activeProfileType === 'adult' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Designation / Job Title</label>
                <input
                  type="text"
                  value={info.jobTitle}
                  onChange={(e) => updateInfo('jobTitle', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Company Name</label>
                <input
                  type="text"
                  value={info.companyName}
                  onChange={(e) => updateInfo('companyName', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Business Category</label>
                <input
                  type="text"
                  value={info.businessCategory}
                  onChange={(e) => updateInfo('businessCategory', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                  placeholder="e.g. Consulting, Real Estate, Technology"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Website</label>
                <input
                  type="text"
                  value={info.website}
                  onChange={(e) => updateInfo('website', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                  placeholder="https://yourcompany.com"
                />
              </div>
            </>
          )}

          {activeProfileType === 'kids' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Date of Birth / Age</label>
                <input
                  type="text"
                  value={info.dateOfBirth || ''}
                  onChange={(e) => updateInfo('dateOfBirth', e.target.value)}
                  placeholder="e.g. 12 Aug 2017 (8 yrs)"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Blood Group</label>
                <select
                  value={info.bloodGroup || ''}
                  onChange={(e) => updateInfo('bloodGroup', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">Select Blood Group</option>
                  {BLOOD_GROUP_OPTIONS.map((bg) => (
                    <option key={bg} value={bg}>{bg}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Parent / Guardian Name *</label>
                <input
                  type="text"
                  required
                  value={info.parentName || ''}
                  onChange={(e) => updateInfo('parentName', e.target.value)}
                  placeholder="Parent or guardian full name"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Parent / Guardian Mobile *</label>
                <input
                  type="tel"
                  required
                  value={info.parentMobile || ''}
                  onChange={(e) => updateInfo('parentMobile', e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">School / Class / Nursery</label>
                <input
                  type="text"
                  value={info.schoolOrClass || ''}
                  onChange={(e) => updateInfo('schoolOrClass', e.target.value)}
                  placeholder="e.g. Delhi Public School · Grade 3"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Allergies / Medical Information</label>
                <input
                  type="text"
                  value={info.allergiesOrMedical || ''}
                  onChange={(e) => updateInfo('allergiesOrMedical', e.target.value)}
                  placeholder="e.g. Peanut allergy, carries inhaler"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Special Instructions for Helpers</label>
                <input
                  type="text"
                  value={info.specialNotes || ''}
                  onChange={(e) => updateInfo('specialNotes', e.target.value)}
                  placeholder="e.g. Bus stop pickup instructions or alternate family reach"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </>
          )}

          {activeProfileType === 'pets' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Pet Type *</label>
                <select
                  value={info.petType || 'Dog'}
                  onChange={(e) => updateInfo('petType', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {PET_TYPE_OPTIONS.map((pt) => (
                    <option key={pt} value={pt}>{pt}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Breed</label>
                <input
                  type="text"
                  value={info.breed || ''}
                  onChange={(e) => updateInfo('breed', e.target.value)}
                  placeholder="e.g. Golden Retriever / Persian Cat"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Age / DOB</label>
                <input
                  type="text"
                  value={info.dateOfBirth || ''}
                  onChange={(e) => updateInfo('dateOfBirth', e.target.value)}
                  placeholder="e.g. 2 years"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Gender</label>
                <select
                  value={info.petGender || ''}
                  onChange={(e) => updateInfo('petGender', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">Select</option>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Color / Distinct Markings</label>
                <input
                  type="text"
                  value={info.petColor || ''}
                  onChange={(e) => updateInfo('petColor', e.target.value)}
                  placeholder="e.g. Golden fawn with white chest"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Microchip ID (if any)</label>
                <input
                  type="text"
                  value={info.microchipId || ''}
                  onChange={(e) => updateInfo('microchipId', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Owner Name *</label>
                <input
                  type="text"
                  required
                  value={info.ownerName || ''}
                  onChange={(e) => updateInfo('ownerName', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Owner Mobile *</label>
                <input
                  type="tel"
                  required
                  value={info.ownerMobile || ''}
                  onChange={(e) => updateInfo('ownerMobile', e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Veterinarian / Clinic Name</label>
                <input
                  type="text"
                  value={info.vetName || ''}
                  onChange={(e) => updateInfo('vetName', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Veterinarian Phone</label>
                <input
                  type="tel"
                  value={info.vetPhone || ''}
                  onChange={(e) => updateInfo('vetPhone', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Medical / Allergy / Dietary Notes</label>
                <input
                  type="text"
                  value={info.allergiesOrMedical || ''}
                  onChange={(e) => updateInfo('allergiesOrMedical', e.target.value)}
                  placeholder="e.g. Vaccinated, scared of loud noises, daily medication"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </>
          )}

          {activeProfileType === 'belongings' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Item Category *</label>
                <select
                  value={info.itemCategory || 'Bag / Backpack'}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val !== 'Other' && activeProfile) {
                      setActiveProfile({
                        ...activeProfile,
                        ...(val === 'Helmet' ? { selectedTemplate: 'belongings-helmet-sticker-round' } : {}),
                        personalInformation: {
                          ...activeProfile.personalInformation,
                          itemCategory: val,
                          itemCategoryOther: '',
                        },
                      });
                    } else {
                      updateInfo('itemCategory', val);
                    }
                  }}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {BELONGING_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>
              {(info.itemCategory || '') === 'Other' && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Describe Other Item *
                  </label>
                  <input
                    type="text"
                    required
                    value={info.itemCategoryOther || ''}
                    onChange={(e) => updateInfo('itemCategoryOther', e.target.value)}
                    placeholder="e.g. Camera Tripod, Hearing Aid, Musical Instrument, Toolbox"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Brand / Model / Color</label>
                <input
                  type="text"
                  value={info.brandModel || ''}
                  onChange={(e) => updateInfo('brandModel', e.target.value)}
                  placeholder="e.g. MacBook Pro 14 Space Black"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Unique ID / Serial / Identifying Mark</label>
                <input
                  type="text"
                  value={info.serialNumber || ''}
                  onChange={(e) => updateInfo('serialNumber', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Owner Name *</label>
                <input
                  type="text"
                  required
                  value={info.ownerName || ''}
                  onChange={(e) => updateInfo('ownerName', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Owner Mobile *</label>
                <input
                  type="tel"
                  required
                  value={info.ownerMobile || ''}
                  onChange={(e) => updateInfo('ownerMobile', e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Finder / Return Instructions or Reward Message</label>
                <input
                  type="text"
                  value={info.finderNotes || ''}
                  onChange={(e) => updateInfo('finderNotes', e.target.value)}
                  placeholder="e.g. Thank you for scanning! Please call or WhatsApp — reward on safe return."
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </>
          )}

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {activeProfileType === 'adult'
                ? 'Short Biography (Rich Formatting: Bold, Italic, Underline, Alignment & Colors)'
                : 'Profile Notes / About (Optional)'}
            </label>
            <RichBioEditor
              value={info.shortBio}
              onChange={(html) => updateInfo('shortBio', html)}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {activeProfileType === 'adult' ? 'Mobile Number' : 'Primary Contact Mobile'}
            </label>
            <input
              type="tel"
              value={info.mobile}
              onChange={(e) => updateInfo('mobile', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
              placeholder="+91 9876543210"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Alternate Mobile Number</label>
            <input
              type="tel"
              value={info.alternateMobile}
              onChange={(e) => updateInfo('alternateMobile', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
            />
          </div>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-600">WhatsApp Number</label>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#7C3AED] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={sameWhatsappAsMobile}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSameWhatsappAsMobile(checked);
                    if (checked) {
                      if (info.mobile) {
                        setActiveProfile({
                          ...activeProfile,
                          personalInformation: { ...info, whatsapp: info.mobile },
                        });
                      } else if (info.whatsapp) {
                        setActiveProfile({
                          ...activeProfile,
                          personalInformation: { ...info, mobile: info.whatsapp },
                        });
                      }
                    }
                  }}
                  className="h-3.5 w-3.5 accent-[#7C3AED] rounded"
                />
                <span>Same as Mobile Number</span>
              </label>
            </div>
            <input
              type="tel"
              value={sameWhatsappAsMobile ? info.mobile : info.whatsapp}
              readOnly={sameWhatsappAsMobile}
              onChange={(e) => {
                if (sameWhatsappAsMobile) return;
                updateInfo('whatsapp', e.target.value);
              }}
              className={`w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono ${
                sameWhatsappAsMobile ? 'bg-slate-50 text-slate-600' : 'bg-white'
              }`}
              placeholder="919876543210"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Email Address</label>
            <input
              type="email"
              value={info.email}
              onChange={(e) => updateInfo('email', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          {activeProfileType === 'adult' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Alternate Email</label>
              <input
                type="email"
                value={info.alternateEmail}
                onChange={(e) => updateInfo('alternateEmail', e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {activeProfileType === 'adult' ? 'Business Address' : 'Return / Residential Street Address'}
            </label>
            <input
              type="text"
              value={info.businessAddress}
              onChange={(e) => updateInfo('businessAddress', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
              placeholder={activeProfileType === 'adult' ? 'Office / Building / Street' : 'Apartment / Street / Area'}
            />
          </div>
          {activeProfileType === 'adult' && (
            <div className="md:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="block text-xs font-medium text-slate-600">Personal Address</label>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#7C3AED] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={samePersonalAsBusiness}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setSamePersonalAsBusiness(checked);
                      if (checked) {
                        if (info.businessAddress) {
                          setActiveProfile({
                            ...activeProfile,
                            personalInformation: { ...info, personalAddress: info.businessAddress },
                          });
                        } else if (info.personalAddress) {
                          setActiveProfile({
                            ...activeProfile,
                            personalInformation: { ...info, businessAddress: info.personalAddress },
                          });
                        }
                      }
                    }}
                    className="h-3.5 w-3.5 accent-[#7C3AED] rounded"
                  />
                  <span>Same as Business Address</span>
                </label>
              </div>
              <input
                type="text"
                value={samePersonalAsBusiness ? info.businessAddress : info.personalAddress || ''}
                readOnly={samePersonalAsBusiness}
                onChange={(e) => {
                  if (samePersonalAsBusiness) return;
                  updateInfo('personalAddress', e.target.value);
                }}
                className={`w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm ${
                  samePersonalAsBusiness ? 'bg-slate-50 text-slate-600' : 'bg-white'
                }`}
                placeholder="Home / Residential Address"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">City</label>
            <input
              type="text"
              value={info.city}
              onChange={(e) => updateInfo('city', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">State</label>
            <select
              value={info.state}
              onChange={(e) => updateInfo('state', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
            >
              {INDIAN_STATES.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">PIN Code</label>
            <input
              type="text"
              maxLength={6}
              value={info.pinCode}
              onChange={(e) => updateInfo('pinCode', e.target.value.replace(/\D/g, ''))}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Country</label>
            <input
              type="text"
              value={info.country}
              onChange={(e) => updateInfo('country', e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          {/* Emergency Contact Section (All Types) + Adult Optional Govt IDs & Blood Group */}
          <div className="md:col-span-2 pt-4 mt-2 border-t border-[#E9E4F5]">
            <h3 className="font-display font-bold text-sm text-[#18142C] mb-3">
              Emergency Contact {activeProfileType === 'adult' ? '& Medical / Identity Details (Optional)' : '& SOS Contact'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Emergency Contact Name</label>
                <input
                  type="text"
                  value={info.emergencyContactName || ''}
                  onChange={(e) => updateInfo('emergencyContactName', e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Relation</label>
                <input
                  type="text"
                  value={info.emergencyContactRelation || ''}
                  onChange={(e) => updateInfo('emergencyContactRelation', e.target.value)}
                  placeholder="e.g. Spouse, Parent, Sibling"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Emergency Phone</label>
                <input
                  type="tel"
                  value={info.emergencyContactPhone || ''}
                  onChange={(e) => updateInfo('emergencyContactPhone', e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>

              {(activeProfileType === 'adult' || activeProfileType === 'belongings') && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Blood Group {activeProfileType === 'belongings' ? '(Helpful for Helmet / SOS)' : '(Optional)'}
                  </label>
                  <select
                    value={info.bloodGroup || ''}
                    onChange={(e) => updateInfo('bloodGroup', e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="">Not specified</option>
                    {BLOOD_GROUP_OPTIONS.map((bg) => (
                      <option key={bg} value={bg}>{bg}</option>
                    ))}
                  </select>
                </div>
              )}

              {activeProfileType === 'adult' && (() => {
                const vis = activeProfile.visibilitySettings;
                const aadhaarSelectValue: 'hidden' | 'masked' | 'full' = !vis.aadhaarNumber
                  ? 'hidden'
                  : vis.aadhaarDisplayMode === 'full'
                    ? 'full'
                    : 'masked';
                const panSelectValue: 'hidden' | 'masked' | 'full' = !vis.panNumber
                  ? 'hidden'
                  : vis.panDisplayMode === 'full'
                    ? 'full'
                    : 'masked';

                const updateIdDisplayChoice = (
                  kind: 'aadhaar' | 'pan',
                  choice: 'hidden' | 'masked' | 'full'
                ) => {
                  const isVisible = choice !== 'hidden';
                  const mode: IdDisplayMode = choice === 'full' ? 'full' : 'masked';
                  setActiveProfile({
                    ...activeProfile,
                    visibilitySettings: {
                      ...vis,
                      ...(kind === 'aadhaar'
                        ? { aadhaarNumber: isVisible, aadhaarDisplayMode: mode }
                        : { panNumber: isVisible, panDisplayMode: mode }),
                    },
                  });
                };

                return (
                  <>
                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-slate-600">
                        Aadhaar Number (Optional · Masked by Default)
                      </label>
                      <input
                        type="text"
                        maxLength={14}
                        value={info.aadhaarNumber || ''}
                        onChange={(e) => updateInfo('aadhaarNumber', e.target.value)}
                        placeholder="1234 5678 9012"
                        className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono"
                      />
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
                        <label
                          htmlFor="profile-aadhaar-display-mode"
                          className="text-[11px] font-semibold text-slate-600"
                        >
                          Public Profile Display:
                        </label>
                        <select
                          id="profile-aadhaar-display-mode"
                          value={aadhaarSelectValue}
                          onChange={(e) =>
                            updateIdDisplayChoice(
                              'aadhaar',
                              e.target.value as 'hidden' | 'masked' | 'full'
                            )
                          }
                          className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-semibold text-[#18142C]"
                        >
                          <option value="hidden">Hidden on Public Profile</option>
                          <option value="masked">Masked (XXXX XXXX 1234) — Rule Default</option>
                          <option value="full">Show Complete Aadhaar Number</option>
                        </select>
                      </div>
                      {info.aadhaarNumber && (
                        <p className="text-[11px] text-slate-500">
                          Public view:{' '}
                          <span className="font-mono font-semibold text-[#18142C]">
                            {aadhaarSelectValue === 'hidden'
                              ? 'Hidden'
                              : aadhaarSelectValue === 'full'
                                ? info.aadhaarNumber
                                : maskAadhaar(info.aadhaarNumber)}
                          </span>
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-slate-600">
                        PAN Number (Optional · Masked by Default)
                      </label>
                      <input
                        type="text"
                        maxLength={10}
                        value={info.panNumber || ''}
                        onChange={(e) => updateInfo('panNumber', e.target.value.toUpperCase())}
                        placeholder="ABCDE1234F"
                        className="w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm font-mono uppercase"
                      />
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
                        <label
                          htmlFor="profile-pan-display-mode"
                          className="text-[11px] font-semibold text-slate-600"
                        >
                          Public Profile Display:
                        </label>
                        <select
                          id="profile-pan-display-mode"
                          value={panSelectValue}
                          onChange={(e) =>
                            updateIdDisplayChoice(
                              'pan',
                              e.target.value as 'hidden' | 'masked' | 'full'
                            )
                          }
                          className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-semibold text-[#18142C]"
                        >
                          <option value="hidden">Hidden on Public Profile</option>
                          <option value="masked">Masked (XXXXXX234F) — Rule Default</option>
                          <option value="full">Show Complete PAN Number</option>
                        </select>
                      </div>
                      {info.panNumber && (
                        <p className="text-[11px] text-slate-500">
                          Public view:{' '}
                          <span className="font-mono font-semibold text-[#18142C]">
                            {panSelectValue === 'hidden'
                              ? 'Hidden'
                              : panSelectValue === 'full'
                                ? info.panNumber
                                : maskPan(info.panNumber)}
                          </span>
                        </p>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleDeleteCurrentProfile}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-rose-300 text-sm font-semibold text-rose-700 hover:bg-rose-50"
          >
            <Trash2 className="h-4 w-4" />
            <span>Delete Digital Profile</span>
          </button>

          <div className="flex flex-wrap items-center gap-3">
            {hasPaid ? (
              <a
                href={`/p/${activeProfile.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <ExternalLink className="h-4 w-4" />
                <span>Open Public Profile</span>
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setPreviewOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-4 w-4" />
                <span>Watermarked Preview</span>
              </button>
            )}
            <Link
              to="/dashboard/visibility"
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Configure Visibility
            </Link>
            <button
              type="button"
              disabled={saving}
              onClick={() => saveCurrentProfile(true)}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-sm font-semibold disabled:opacity-50"
            >
              <CreditCard className="h-4 w-4" />
              <span>Save &amp; Preview Ready Card</span>
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-xl bg-[#18142C] hover:bg-[#2A2048] text-white text-sm font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </div>
      </form>
      <WatermarkedProfileModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        profile={activeProfile}
        isPaid={hasPaid}
      />
      <ProfilePhotoEditorModal
        open={photoEditorOpen}
        imageSrc={pendingPhotoSrc || info.photoDataUrl || ''}
        onClose={() => setPhotoEditorOpen(false)}
        onSave={(croppedUrl) => {
          updateInfo('photoDataUrl', croppedUrl);
          notify('Photo updated', 'Click Save Profile to publish your cropped photo.', 'success');
        }}
      />
      <CreateDigitalProfileModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        profilesCount={profiles.length}
        existingProfiles={profiles}
        initialProfileType={createProfileType}
        onCreated={async (created) => {
          await reload();
          notify('Digital profile created', `Now editing "${created.profileLabel}".`, 'success');
        }}
      />
    </PortalLayout>
  );
};

// 3. Social Links Manager (Auto-Saves Immediately on Add / Toggle / Move / Delete)
export const CustomerSocialLinksPage: React.FC = () => {
  const { profiles, activeProfile, setActiveProfile, selectProfile, loading, reload } = useActiveCustomerProfile();
  const { appSettings } = useAuth();
  const { notify } = useToast();
  const [platform, setPlatform] = useState<SocialPlatformId>('linkedin');
  const [label, setLabel] = useState('LinkedIn');
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [autoSaveNote, setAutoSaveNote] = useState('');
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createProfileType, setCreateProfileType] = useState<ProfileType>('adult');

  useEffect(() => {
    if (activeProfile?.profileType) {
      setCreateProfileType(activeProfile.profileType);
    }
  }, [activeProfile?.profileId, activeProfile?.profileType]);

  const persistSocialProfile = async (nextProfile: ProfileRecord, toastTitle?: string) => {
    setActiveProfile(nextProfile);
    setSaving(true);
    setAutoSaveNote('Auto-saving...');
    try {
      await saveProfileAndSyncPublic(nextProfile, undefined, appSettings.inactiveProfileMessage);
      setAutoSaveNote('All changes auto-saved');
      if (toastTitle) notify(toastTitle, 'Synced to your public profile.', 'success');
    } catch (err) {
      setAutoSaveNote('');
      notify('Save failed', err instanceof Error ? err.message : 'Unable to save social link.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProfile) return;
    try {
      const normalized = url.startsWith('http') ? url : `https://${url}`;
      new URL(normalized);
      const item: SocialLinkItem = {
        id: `soc_${Date.now()}`,
        platform,
        label: label.trim() || platform,
        url: normalized,
        enabled: true,
        order: activeProfile.socialLinks.length,
      };
      const nextProfile: ProfileRecord = {
        ...activeProfile,
        socialLinks: [...activeProfile.socialLinks, item],
        visibilitySettings: {
          ...activeProfile.visibilitySettings,
          socialLinks: { ...activeProfile.visibilitySettings.socialLinks, [item.id]: true },
        },
      };
      setUrl('');
      await persistSocialProfile(nextProfile, `${item.label} added & saved`);
    } catch {
      notify('Invalid URL', 'Please enter a valid web or social URL.', 'error');
    }
  };

  const moveLink = async (idx: number, dir: -1 | 1) => {
    if (!activeProfile) return;
    const list = [...activeProfile.socialLinks];
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    const nextProfile: ProfileRecord = {
      ...activeProfile,
      socialLinks: list.map((item, i) => ({ ...item, order: i })),
    };
    await persistSocialProfile(nextProfile);
  };

  const handleSave = async () => {
    if (!activeProfile) return;
    await persistSocialProfile(activeProfile, 'Social links saved');
  };

  if (loading) {
    return (
      <PortalLayout portal="customer" title="Social Links">
        <div className="h-48 bg-slate-200 rounded-xl animate-pulse" />
      </PortalLayout>
    );
  }

  if (!activeProfile) {
    return (
      <PortalLayout portal="customer" title="Social Links">
        <CustomerProfileHubHeader
          activeTab="social"
          profiles={profiles}
          activeProfile={null}
          onSelectProfile={selectProfile}
          selectedProfileType={createProfileType}
          onChangeProfileType={setCreateProfileType}
          onOpenCreateModal={() => setCreateModalOpen(true)}
          canCreateProfile
        />
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm text-slate-600">Select a profile type and create a digital profile first to add social links.</p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <label htmlFor="social-empty-profile-type" className="text-xs font-semibold text-slate-600">
              Profile Type:
            </label>
            <select
              id="social-empty-profile-type"
              value={createProfileType}
              onChange={(e) => setCreateProfileType(e.target.value as ProfileType)}
              className="px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C]"
            >
              {PROFILE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-semibold"
            >
              <Plus className="h-4 w-4" />
              <span>Create Digital Profile</span>
            </button>
          </div>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async () => { await reload(); }}
        />
      </PortalLayout>
    );
  }

  return (
    <PortalLayout portal="customer" title="My Profile & Visibility">
      <CustomerProfileHubHeader
        activeTab="social"
        profiles={profiles}
        activeProfile={activeProfile}
        onSelectProfile={selectProfile}
        selectedProfileType={createProfileType}
        onChangeProfileType={setCreateProfileType}
        onOpenCreateModal={() => setCreateModalOpen(true)}
        canCreateProfile={appSettings.multipleProfilesEnabled}
      />
      <div className="space-y-6">
        <form onSubmit={handleAdd} className="bg-white border border-slate-200 rounded-2xl p-6 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Platform</label>
            <select
              value={platform}
              onChange={(e) => {
                const pid = e.target.value as SocialPlatformId;
                setPlatform(pid);
                const found = SOCIAL_PLATFORMS.find((p) => p.id === pid);
                if (found) setLabel(found.label);
              }}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
            >
              {SOCIAL_PLATFORMS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Display Label</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Profile URL</label>
            <input
              type="text"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={SOCIAL_PLATFORMS.find((p) => p.id === platform)?.placeholder}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#7C3AED] text-white rounded-lg text-sm font-semibold hover:bg-[#6D28D9] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>Add &amp; Save Link</span>
          </button>
        </form>

        <div className="bg-white border border-[#E9E4F5] rounded-2xl divide-y divide-[#F0ECF9]">
          {activeProfile.socialLinks.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No social links added yet. Add WhatsApp, LinkedIn, Instagram, or portfolio URLs above — links save automatically.
            </div>
          ) : (
            activeProfile.socialLinks.map((item, idx) => (
              <div key={item.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-sm text-[#18142C]">{item.label}</div>
                  <div className="text-xs text-slate-500 truncate">{item.url}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 mr-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={item.enabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        const nextLinks = activeProfile.socialLinks.map((s) =>
                          s.id === item.id ? { ...s, enabled: checked } : s
                        );
                        persistSocialProfile({
                          ...activeProfile,
                          socialLinks: nextLinks,
                          visibilitySettings: {
                            ...activeProfile.visibilitySettings,
                            socialLinks: {
                              ...activeProfile.visibilitySettings.socialLinks,
                              [item.id]: checked,
                            },
                          },
                        });
                      }}
                    />
                    <span>Enabled</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => moveLink(idx, -1)}
                    className="p-2 border border-slate-200 rounded-lg hover:bg-slate-50"
                    aria-label="Move up"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveLink(idx, 1)}
                    className="p-2 border border-slate-200 rounded-lg hover:bg-slate-50"
                    aria-label="Move down"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextSocialMap = { ...(activeProfile.visibilitySettings.socialLinks || {}) };
                      delete nextSocialMap[item.id];
                      persistSocialProfile(
                        {
                          ...activeProfile,
                          socialLinks: activeProfile.socialLinks.filter((s) => s.id !== item.id),
                          visibilitySettings: {
                            ...activeProfile.visibilitySettings,
                            socialLinks: nextSocialMap,
                          },
                        },
                        'Social link removed'
                      );
                    }}
                    className="p-2 border border-rose-200 text-rose-600 rounded-lg hover:bg-rose-50"
                    aria-label="Delete link"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-emerald-700 font-medium">
            {autoSaveNote || 'Social links save automatically when added, toggled, reordered, or deleted.'}
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-6 py-2.5 bg-[#18142C] hover:bg-[#2A2048] text-white rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Social Links'}
          </button>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async () => { await reload(); }}
        />
      </div>
    </PortalLayout>
  );
};

// 4. Custom Fields Manager (Auto-Saves Immediately)
export const CustomerCustomFieldsPage: React.FC = () => {
  const { profiles, activeProfile, setActiveProfile, selectProfile, loading, reload } = useActiveCustomerProfile();
  const { appSettings } = useAuth();
  const { notify } = useToast();
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [type, setType] = useState<CustomFieldType>('text');
  const [saving, setSaving] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createProfileType, setCreateProfileType] = useState<ProfileType>('adult');

  useEffect(() => {
    if (activeProfile?.profileType) {
      setCreateProfileType(activeProfile.profileType);
    }
  }, [activeProfile?.profileId, activeProfile?.profileType]);

  const persistCustomFields = async (nextProfile: ProfileRecord, toastTitle?: string) => {
    setActiveProfile(nextProfile);
    setSaving(true);
    try {
      await saveProfileAndSyncPublic(nextProfile, undefined, appSettings.inactiveProfileMessage);
      if (toastTitle) notify(toastTitle, 'Only fields marked visible appear on your public URL.', 'success');
    } catch (err) {
      notify('Save failed', err instanceof Error ? err.message : 'Unable to save custom fields.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProfile || !label.trim() || !value.trim()) return;
    const item: CustomFieldItem = {
      id: `cf_${Date.now()}`,
      label: label.trim(),
      value: value.trim(),
      type,
      order: activeProfile.customFields.length,
      visible: true,
    };
    const nextProfile: ProfileRecord = {
      ...activeProfile,
      customFields: [...activeProfile.customFields, item],
    };
    setLabel('');
    setValue('');
    await persistCustomFields(nextProfile, `${item.label} added & saved`);
  };

  const handleSave = async () => {
    if (!activeProfile) return;
    await persistCustomFields(activeProfile, 'Custom fields updated');
  };

  if (loading) {
    return (
      <PortalLayout portal="customer" title="Custom Fields">
        <div className="h-48 bg-slate-200 rounded-xl animate-pulse" />
      </PortalLayout>
    );
  }

  if (!activeProfile) {
    return (
      <PortalLayout portal="customer" title="Custom Fields">
        <CustomerProfileHubHeader
          activeTab="custom"
          profiles={profiles}
          activeProfile={null}
          onSelectProfile={selectProfile}
          selectedProfileType={createProfileType}
          onChangeProfileType={setCreateProfileType}
          onOpenCreateModal={() => setCreateModalOpen(true)}
          canCreateProfile
        />
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm text-slate-600">Select a profile type and create a digital profile first to add custom fields.</p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <label htmlFor="custom-empty-profile-type" className="text-xs font-semibold text-slate-600">
              Profile Type:
            </label>
            <select
              id="custom-empty-profile-type"
              value={createProfileType}
              onChange={(e) => setCreateProfileType(e.target.value as ProfileType)}
              className="px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C]"
            >
              {PROFILE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-semibold"
            >
              <Plus className="h-4 w-4" />
              <span>Create Digital Profile</span>
            </button>
          </div>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async () => { await reload(); }}
        />
      </PortalLayout>
    );
  }

  return (
    <PortalLayout portal="customer" title="My Profile & Visibility">
      <CustomerProfileHubHeader
        activeTab="custom"
        profiles={profiles}
        activeProfile={activeProfile}
        onSelectProfile={selectProfile}
        selectedProfileType={createProfileType}
        onChangeProfileType={setCreateProfileType}
        onOpenCreateModal={() => setCreateModalOpen(true)}
        canCreateProfile={appSettings.multipleProfilesEnabled}
      />
      <div className="space-y-6">
        <form onSubmit={handleAdd} className="bg-white border border-slate-200 rounded-2xl p-6 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Field Label</label>
            <input
              type="text"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. GST Number, Booking Link"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as CustomFieldType)}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
            >
              <option value="text">Text</option>
              <option value="phone">Phone</option>
              <option value="email">Email</option>
              <option value="url">URL</option>
              <option value="address">Address</option>
              <option value="date">Date</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Value</label>
            <input
              type="text"
              required
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Enter field value"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#7C3AED] hover:bg-[#6D28D9] text-white rounded-lg text-sm font-semibold disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>Add &amp; Save Field</span>
          </button>
        </form>

        <div className="bg-white border border-[#E9E4F5] rounded-2xl divide-y divide-[#F0ECF9]">
          {activeProfile.customFields.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No custom fields yet. Add GST numbers, registration IDs, office numbers, or appointment URLs.
            </div>
          ) : (
            activeProfile.customFields.map((field) => (
              <div key={field.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[#18142C]">
                    {field.label} <span className="text-xs font-normal text-slate-400">· {field.type}</span>
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">{field.value}</div>
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={field.visible}
                      onChange={(e) => {
                        const next = activeProfile.customFields.map((f) =>
                          f.id === field.id ? { ...f, visible: e.target.checked } : f
                        );
                        persistCustomFields({ ...activeProfile, customFields: next });
                      }}
                    />
                    <span>Publicly Visible</span>
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      persistCustomFields(
                        {
                          ...activeProfile,
                          customFields: activeProfile.customFields.filter((f) => f.id !== field.id),
                        },
                        'Custom field deleted'
                      )
                    }
                    className="p-2 border border-rose-200 text-rose-600 rounded-lg hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-6 py-2.5 bg-[#18142C] hover:bg-[#2A2048] text-white rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Custom Fields'}
          </button>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async () => { await reload(); }}
        />
      </div>
    </PortalLayout>
  );
};

// 5. Public Profile Visibility Controls (Auto-Saves & Syncs Immediately)
export const CustomerVisibilityPage: React.FC = () => {
  const { profiles, activeProfile, setActiveProfile, selectProfile, loading, reload } = useActiveCustomerProfile();
  const { userRecord, appSettings } = useAuth();
  const { notify } = useToast();
  const [saving, setSaving] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createProfileType, setCreateProfileType] = useState<ProfileType>('adult');
  const [syncNote, setSyncNote] = useState('');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (activeProfile?.profileType) {
      setCreateProfileType(activeProfile.profileType);
    }
  }, [activeProfile?.profileId, activeProfile?.profileType]);

  useEffect(() => {
    if (!userRecord) return;
    getCustomerOrders(userRecord.uid).then(setOrders);
  }, [userRecord]);

  if (loading) {
    return (
      <PortalLayout portal="customer" title="My Profile & Visibility">
        <div className="h-64 bg-slate-200 rounded-xl animate-pulse" />
      </PortalLayout>
    );
  }

  if (!activeProfile) {
    return (
      <PortalLayout portal="customer" title="My Profile & Visibility">
        <CustomerProfileHubHeader
          activeTab="visibility"
          profiles={profiles}
          activeProfile={null}
          onSelectProfile={selectProfile}
          selectedProfileType={createProfileType}
          onChangeProfileType={setCreateProfileType}
          onOpenCreateModal={() => setCreateModalOpen(true)}
          canCreateProfile
        />
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm text-slate-600">Select a profile type and create a digital profile first to configure public visibility settings.</p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <label htmlFor="visibility-empty-profile-type" className="text-xs font-semibold text-slate-600">
              Profile Type:
            </label>
            <select
              id="visibility-empty-profile-type"
              value={createProfileType}
              onChange={(e) => setCreateProfileType(e.target.value as ProfileType)}
              className="px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white text-[#18142C]"
            >
              {PROFILE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-semibold"
            >
              <Plus className="h-4 w-4" />
              <span>Create Digital Profile</span>
            </button>
          </div>
        </div>
        <CreateDigitalProfileModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          profilesCount={profiles.length}
          existingProfiles={profiles}
          initialProfileType={createProfileType}
          onCreated={async () => { await reload(); }}
        />
      </PortalLayout>
    );
  }

  const activeProfileType: ProfileType = activeProfile.profileType || 'adult';
  const hasPaid =
    isOrderPaymentConfirmed(orders, activeProfile.profileId, activeProfile.slug) ||
    Boolean(activeProfile.adminApproved) ||
    Boolean(activeProfile.paymentConfirmed) ||
    activeProfileType !== 'adult';
  const isDisabledByAdmin = Boolean(activeProfile.adminDisabled);
  const vis = activeProfile.visibilitySettings;
  const info = activeProfile.personalInformation;

  const persistVisibility = async (nextProfile: ProfileRecord, toastMsg?: string) => {
    setActiveProfile(nextProfile);
    setSaving(true);
    setSyncNote('Syncing to public profile...');
    try {
      await saveProfileAndSyncPublic(nextProfile, undefined, appSettings.inactiveProfileMessage);
      setSyncNote('Synced with public profile');
      if (toastMsg) notify('Visibility updated', toastMsg, 'success');
    } catch (err) {
      setSyncNote('');
      notify('Sync failed', err instanceof Error ? err.message : 'Unable to sync public profile.', 'error');
    } finally {
      setSaving(false);
    }
  };

  type BooleanVisibilityField = keyof Omit<
    VisibilitySettings,
    'socialLinks' | 'aadhaarDisplayMode' | 'panDisplayMode'
  >;

  const toggleField = (key: BooleanVisibilityField) => {
    persistVisibility({
      ...activeProfile,
      visibilitySettings: { ...vis, [key]: !vis[key] },
    });
  };

  const setIdDisplayMode = (field: 'aadhaarDisplayMode' | 'panDisplayMode', mode: IdDisplayMode) => {
    persistVisibility({
      ...activeProfile,
      visibilitySettings: {
        ...vis,
        ...(field === 'aadhaarDisplayMode'
          ? { aadhaarNumber: true, aadhaarDisplayMode: mode }
          : { panNumber: true, panDisplayMode: mode }),
      },
    });
  };

  const commonFields: {
    key: BooleanVisibilityField;
    label: string;
    hasValue: boolean;
  }[] = [
    { key: 'photo', label: 'Profile Photo', hasValue: Boolean(info.photoDataUrl) },
    {
      key: 'fullName',
      label:
        PROFILE_TYPE_OPTIONS.find((o) => o.id === activeProfileType)?.nameLabel || 'Full Name',
      hasValue: Boolean(info.fullName),
    },
    { key: 'shortBio', label: 'Biography / Notes', hasValue: Boolean(info.shortBio) },
    { key: 'mobile', label: 'Mobile Number', hasValue: Boolean(info.mobile) },
    { key: 'whatsapp', label: 'WhatsApp', hasValue: Boolean(info.whatsapp) },
    { key: 'email', label: 'Email Address', hasValue: Boolean(info.email) },
    {
      key: 'businessAddress',
      label: activeProfileType === 'adult' ? 'Business Address' : 'Return / Residential Address',
      hasValue: Boolean(info.businessAddress || info.city || info.state || info.pinCode),
    },
    {
      key: 'emergencyContact',
      label: 'Emergency Contact',
      hasValue: Boolean(info.emergencyContactPhone || info.emergencyContactName),
    },
    { key: 'alternateMobile', label: 'Alternate Mobile', hasValue: Boolean(info.alternateMobile) },
  ];

  const typeSpecificFields: {
    key: BooleanVisibilityField;
    label: string;
    hasValue: boolean;
  }[] =
    activeProfileType === 'adult'
      ? [
          { key: 'jobTitle', label: 'Job Title / Designation', hasValue: Boolean(info.jobTitle) },
          { key: 'companyName', label: 'Company Name', hasValue: Boolean(info.companyName) },
          { key: 'businessCategory', label: 'Business Category', hasValue: Boolean(info.businessCategory) },
          { key: 'website', label: 'Website', hasValue: Boolean(info.website) },
          { key: 'personalAddress', label: 'Personal Address', hasValue: Boolean(info.personalAddress) },
          { key: 'alternateEmail', label: 'Alternate Email', hasValue: Boolean(info.alternateEmail) },
          { key: 'bloodGroup', label: 'Blood Group', hasValue: Boolean(info.bloodGroup) },
          { key: 'aadhaarNumber', label: 'Aadhaar Number (Optional)', hasValue: Boolean(info.aadhaarNumber) },
          { key: 'panNumber', label: 'PAN Number (Optional)', hasValue: Boolean(info.panNumber) },
        ]
      : activeProfileType === 'kids'
        ? [
            { key: 'parentContact', label: 'Parent / Guardian Contact', hasValue: Boolean(info.parentName || info.parentMobile) },
            { key: 'bloodGroup', label: 'Blood Group', hasValue: Boolean(info.bloodGroup) },
            { key: 'dateOfBirth', label: 'Date of Birth / Age', hasValue: Boolean(info.dateOfBirth) },
            { key: 'schoolOrClass', label: 'School / Class', hasValue: Boolean(info.schoolOrClass) },
            { key: 'medicalInfo', label: 'Allergies, Medical & Special Notes', hasValue: Boolean(info.allergiesOrMedical || info.specialNotes) },
          ]
        : activeProfileType === 'pets'
          ? [
              { key: 'petDetails', label: 'Pet Type, Breed, Markings & Microchip', hasValue: Boolean(info.petType || info.breed || info.microchipId) },
              { key: 'ownerContact', label: 'Owner Name & Mobile', hasValue: Boolean(info.ownerName || info.ownerMobile) },
              { key: 'vetContact', label: 'Veterinarian Contact', hasValue: Boolean(info.vetName || info.vetPhone) },
              { key: 'medicalInfo', label: 'Medical & Allergy Notes', hasValue: Boolean(info.allergiesOrMedical) },
            ]
          : [
              { key: 'itemDetails', label: 'Item Category, Brand & Serial ID', hasValue: Boolean((info.itemCategory && info.itemCategory !== 'Other') || info.itemCategoryOther?.trim() || info.brandModel || info.serialNumber) },
              { key: 'ownerContact', label: 'Owner Name & Mobile', hasValue: Boolean(info.ownerName || info.ownerMobile) },
              { key: 'finderNotes', label: 'Finder & Reward Instructions', hasValue: Boolean(info.finderNotes) },
            ];

  const fieldsList = [...commonFields, ...typeSpecificFields];

  const handleCheckAll = () => {
    const nextSocialMap: Record<string, boolean> = {};
    for (const s of activeProfile.socialLinks) nextSocialMap[s.id] = true;
    persistVisibility(
      {
        ...activeProfile,
        isPublic: true,
        socialLinks: activeProfile.socialLinks.map((s) => ({ ...s, enabled: true })),
        customFields: activeProfile.customFields.map((c) => ({ ...c, visible: true })),
        visibilitySettings: {
          ...DEFAULT_VISIBILITY,
          photo: true,
          fullName: true,
          jobTitle: true,
          companyName: true,
          businessCategory: true,
          shortBio: true,
          mobile: true,
          alternateMobile: true,
          whatsapp: true,
          email: true,
          alternateEmail: true,
          website: true,
          businessAddress: true,
          personalAddress: true,
          emergencyContact: true,
          bloodGroup: true,
          aadhaarNumber: Boolean(info.aadhaarNumber),
          panNumber: Boolean(info.panNumber),
          aadhaarDisplayMode: vis.aadhaarDisplayMode === 'full' ? 'full' : 'masked',
          panDisplayMode: vis.panDisplayMode === 'full' ? 'full' : 'masked',
          dateOfBirth: true,
          parentContact: true,
          schoolOrClass: true,
          medicalInfo: true,
          petDetails: true,
          ownerContact: true,
          vetContact: true,
          itemDetails: true,
          finderNotes: true,
          socialLinks: nextSocialMap,
        },
      },
      'All fields checked and synced to your public profile (government IDs remain masked unless set to Complete).'
    );
  };

  const handleSave = async () => {
    await persistVisibility(activeProfile, 'Public profile & vCard export now reflect your selected fields.');
  };

  return (
    <PortalLayout portal="customer" title="My Profile & Visibility">
      <CustomerProfileHubHeader
        activeTab="visibility"
        profiles={profiles}
        activeProfile={activeProfile}
        onSelectProfile={selectProfile}
        selectedProfileType={createProfileType}
        onChangeProfileType={setCreateProfileType}
        onOpenCreateModal={() => setCreateModalOpen(true)}
        canCreateProfile={appSettings.multipleProfilesEnabled}
      />
      <div className="space-y-6">
        {!hasPaid && !isDisabledByAdmin && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-950">
              <div className="font-bold flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-amber-700" />
                <span>Public Profile Link Masked Until Payment Completed</span>
              </div>
              <p className="mt-0.5 text-amber-800">
                External visitors cannot access your public link until payment is marked completed or approved by an admin.
              </p>
            </div>
            <Link
              to="/dashboard/card-design"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#18142C] hover:bg-[#2A2048] text-white text-xs font-semibold whitespace-nowrap"
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>Order Card &amp; Pay</span>
            </Link>
          </div>
        )}
        <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display font-bold text-base text-[#18142C]">Public Profile Availability</h2>
            <p className="text-xs text-slate-600 mt-1">
              Changes auto-sync to your public profile and vCard (.vcf) downloads. Only fields with saved values appear publicly.
            </p>
            {syncNote && <p className="text-[11px] font-semibold text-emerald-700 mt-1">{syncNote}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleCheckAll}
              className="px-3.5 py-2 rounded-xl border border-[#DDD6FE] text-xs font-semibold text-[#18142C] hover:bg-[#F3EEFF]"
            >
              Show All Fields
            </button>
            <label className="inline-flex items-center gap-2.5 px-4 py-2 rounded-xl border border-[#E9E4F5] bg-[#FAF9FE] cursor-pointer">
              <input
                type="checkbox"
                checked={activeProfile.isPublic}
                onChange={(e) => persistVisibility({ ...activeProfile, isPublic: e.target.checked })}
                className="h-4 w-4 accent-[#7C3AED]"
              />
              <span className="text-sm font-semibold text-[#18142C]">
                {activeProfile.isPublic ? 'Profile Active (Public)' : 'Profile Deactivated'}
              </span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6">
            <h3 className="font-display font-bold text-sm text-[#18142C] mb-4">Personal &amp; Contact Fields</h3>
            <div className="space-y-2.5">
              {fieldsList.map((f) => {
                const isGovId = f.key === 'aadhaarNumber' || f.key === 'panNumber';
                const idModeField = f.key === 'aadhaarNumber' ? 'aadhaarDisplayMode' : 'panDisplayMode';
                const currentIdMode: IdDisplayMode =
                  vis[idModeField] === 'full' ? 'full' : 'masked';

                return (
                  <div
                    key={f.key}
                    className="rounded-lg border border-[#E9E4F5] hover:bg-[#FAF9FE] px-3.5 py-2.5 space-y-2"
                  >
                    <label className="flex items-center justify-between cursor-pointer gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm text-slate-800">{f.label}</span>
                        {!f.hasValue && (
                          <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                            Empty in My Profile
                          </span>
                        )}
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(vis[f.key])}
                        onChange={() => toggleField(f.key)}
                        className="h-4 w-4 accent-[#7C3AED] shrink-0"
                      />
                    </label>
                    {isGovId && Boolean(vis[f.key]) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0ECF9]">
                        <span className="text-[11px] font-medium text-slate-600">
                          Display Format on Public Profile:
                        </span>
                        <select
                          aria-label={
                            f.key === 'aadhaarNumber'
                              ? 'Aadhaar display format'
                              : 'PAN display format'
                          }
                          value={currentIdMode}
                          onChange={(e) =>
                            setIdDisplayMode(idModeField, e.target.value as IdDisplayMode)
                          }
                          className="px-2.5 py-1 border border-slate-300 rounded-md bg-white text-xs font-semibold text-[#18142C]"
                        >
                          <option value="masked">
                            {f.key === 'aadhaarNumber'
                              ? 'Masked (XXXX XXXX 1234)'
                              : 'Masked (XXXXXX234F)'}
                          </option>
                          <option value="full">Show Complete Number</option>
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-6">
            <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6">
              <h3 className="font-display font-bold text-sm text-[#18142C] mb-4">Social Links Visibility</h3>
              {activeProfile.socialLinks.length === 0 ? (
                <p className="text-xs text-slate-500">No social links configured yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {activeProfile.socialLinks.map((link) => {
                    const isVisible =
                      vis.socialLinks?.[link.id] !== undefined
                        ? Boolean(vis.socialLinks[link.id])
                        : Boolean(link.enabled);
                    return (
                      <label
                        key={link.id}
                        className="flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E9E4F5] hover:bg-[#FAF9FE] cursor-pointer"
                      >
                        <span className="text-sm text-slate-800">{link.label}</span>
                        <input
                          type="checkbox"
                          checked={isVisible}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            persistVisibility({
                              ...activeProfile,
                              socialLinks: activeProfile.socialLinks.map((s) =>
                                s.id === link.id ? { ...s, enabled: checked } : s
                              ),
                              visibilitySettings: {
                                ...vis,
                                socialLinks: { ...vis.socialLinks, [link.id]: checked },
                              },
                            });
                          }}
                          className="h-4 w-4 accent-[#7C3AED]"
                        />
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6">
              <h3 className="font-display font-bold text-sm text-[#18142C] mb-4">Custom Fields Visibility</h3>
              {activeProfile.customFields.length === 0 ? (
                <p className="text-xs text-slate-500">No custom fields configured yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {activeProfile.customFields.map((cf) => (
                    <label
                      key={cf.id}
                      className="flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E9E4F5] hover:bg-[#FAF9FE] cursor-pointer"
                    >
                      <span className="text-sm text-slate-800">
                        {cf.label} <span className="text-xs text-slate-400">({cf.value})</span>
                      </span>
                      <input
                        type="checkbox"
                        checked={cf.visible}
                        onChange={(e) => {
                          const next = activeProfile.customFields.map((item) =>
                            item.id === cf.id ? { ...item, visible: e.target.checked } : item
                          );
                          persistVisibility({ ...activeProfile, customFields: next });
                        }}
                        className="h-4 w-4 accent-[#7C3AED]"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {hasPaid ? (
            <a
              href={`/p/${activeProfile.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ExternalLink className="h-4 w-4" />
              <span>Preview Public Profile</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setPreviewOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Eye className="h-4 w-4" />
              <span>Watermarked Preview (URL Locked Until Payment)</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#18142C] hover:bg-[#2A2048] text-white rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
            <span>{saving ? 'Syncing...' : 'Save & Sync Public Profile'}</span>
          </button>
        </div>
      </div>
      <WatermarkedProfileModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        profile={activeProfile}
        isPaid={hasPaid}
      />
      <CreateDigitalProfileModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        profilesCount={profiles.length}
        existingProfiles={profiles}
        initialProfileType={createProfileType}
        onCreated={async () => { await reload(); }}
      />
    </PortalLayout>
  );
};
