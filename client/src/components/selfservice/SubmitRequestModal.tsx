import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ModalEnhanced } from '../common/ModalEnhanced';
import { Stepper } from '../common/Stepper';
import { DynamicForm } from '../common/DynamicForm';
import { REQUEST_CATEGORIES, RequestCategory, RequestType } from '../../config/selfServiceRequests';
import { selfServiceApi } from '../../services/selfServiceApi';
import { makeTx } from '../../utils/portalText';
import { ArrowLeft, ArrowRight, Check, Loader2 } from 'lucide-react';

interface SubmitRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const SubmitRequestModal = ({ isOpen, onClose, onSuccess }: SubmitRequestModalProps) => {
  const { t, i18n } = useTranslation();
  const tx = makeTx(t);
  const isRtl = i18n.language === 'ar';

  const [currentStep, setCurrentStep] = useState(1);
  const [selectedCategory, setSelectedCategory] = useState<RequestCategory | null>(null);
  const [selectedRequestType, setSelectedRequestType] = useState<RequestType | null>(null);
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const steps = [
    { id: 1, title: t('portal.text.category'), description: t('portal.text.choose_category') },
    { id: 2, title: t('portal.text.request_type'), description: t('portal.text.select_type') },
    { id: 3, title: t('portal.text.details'), description: t('portal.text.fill_form') }
  ];

  const handleCategorySelect = (category: RequestCategory) => {
    setSelectedCategory(category);
    setCurrentStep(2);
  };

  const handleRequestTypeSelect = (requestType: RequestType) => {
    setSelectedRequestType(requestType);
    setFormData({});
    setFormErrors({});
    setCurrentStep(3);
  };

  const handleFormChange = (key: string, value: any) => {
    setFormData(prev => ({ ...prev, [key]: value }));
    if (formErrors[key]) {
      setFormErrors(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const validateForm = (): boolean => {
    if (!selectedRequestType) return false;

    const errors: Record<string, string> = {};

    selectedRequestType.fields.forEach(field => {
      const value = formData[field.key];
      const isRequired = field.conditionalRequired
        ? field.conditionalRequired(formData)
        : field.required;
      const isEmpty = !value || (Array.isArray(value) && value.length === 0);

      if (isRequired && isEmpty) {
        errors[field.key] = t('portal.fieldRequired', { field: tx(field.label) });
      }

      if (!isEmpty && field.validation && field.type === 'number') {
        const numValue = Number(value);
        if (field.validation.min !== undefined && numValue < field.validation.min) {
          errors[field.key] = t('portal.minValue', { min: field.validation.min });
        }
        if (field.validation.max !== undefined && numValue > field.validation.max) {
          errors[field.key] = t('portal.maxValue', { max: field.validation.max });
        }
      }
    });

    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const resetAll = () => {
    setCurrentStep(1);
    setSelectedCategory(null);
    setSelectedRequestType(null);
    setFormData({});
    setFormErrors({});
  };

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handleBack = () => {
    if (currentStep === 2) {
      setCurrentStep(1);
      setSelectedCategory(null);
    } else if (currentStep === 3) {
      setCurrentStep(2);
      setSelectedRequestType(null);
      setFormData({});
      setFormErrors({});
    }
  };

  const handleSubmit = async () => {
    if (!validateForm() || !selectedRequestType || !selectedCategory) return;

    try {
      setIsSubmitting(true);
      await selfServiceApi.createRequest({
        typeId: selectedRequestType.id,
        categoryId: selectedCategory.id,
        formData
      });
      toast.success(t('portal.requestSubmitted'));
      onSuccess();
      handleClose();
    } catch (error) {
      console.error('Failed to submit request:', error);
      // Prefer the server's reason (PostgREST/Storage) over raw JS engine messages,
      // which on mobile browsers are cryptic.
      const apiMessage = (error as any)?.response?.data?.message;
      const ownMessage = error instanceof Error && /^(Could not upload|User not authenticated|Employee ID not found)/.test(error.message)
        ? error.message
        : null;
      toast.error(apiMessage || ownMessage || t('portal.text.failed_to_submit_request_please_try_again'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const ForwardIcon = isRtl ? ArrowLeft : ArrowRight;

  return (
    <ModalEnhanced isOpen={isOpen} onClose={handleClose} size="xl" className="max-h-[90vh]">
      <div className="flex max-h-[90vh] flex-col">
        {/* Progress */}
        <div className="border-b border-border px-6 pb-5 pt-6">
          <Stepper steps={steps} currentStep={currentStep} />
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-6">
          {currentStep === 1 && (
            <section>
              <h3 className="text-lg font-semibold text-foreground">{t('portal.chooseCategoryTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{t('portal.chooseCategoryDesc')}</p>
              <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
                {REQUEST_CATEGORIES.map(category => {
                  const Icon = category.icon;
                  return (
                    <button
                      key={category.id}
                      type="button"
                      onClick={() => handleCategorySelect(category)}
                      className="group flex items-start gap-4 rounded-xl border border-border bg-card p-4 text-start transition-all hover:border-primary/50 hover:shadow-sm"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 transition-colors group-hover:bg-primary/15">
                        <Icon className="h-5 w-5 text-primary" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-foreground">{tx(category.title)}</span>
                        <span className="mt-0.5 block text-sm text-muted-foreground">{tx(category.description)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {currentStep === 2 && selectedCategory && (
            <section>
              <h3 className="text-lg font-semibold text-foreground">{t('portal.chooseTypeTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{t('portal.chooseTypeDesc')}</p>
              <div className="mt-5 grid grid-cols-1 gap-2.5">
                {selectedCategory.requestTypes.map(requestType => (
                  <button
                    key={requestType.id}
                    type="button"
                    onClick={() => handleRequestTypeSelect(requestType)}
                    className="group flex items-center gap-4 rounded-xl border border-border bg-card px-4 py-3.5 text-start transition-all hover:border-primary/50 hover:shadow-sm"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-foreground">{tx(requestType.title)}</span>
                      <span className="mt-0.5 block text-sm text-muted-foreground">{tx(requestType.description)}</span>
                    </span>
                    <ForwardIcon className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {currentStep === 3 && selectedRequestType && selectedCategory && (
            <section>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded-full bg-muted px-2.5 py-1">{tx(selectedCategory.title)}</span>
              </div>
              <h3 className="mt-3 text-lg font-semibold text-foreground">{tx(selectedRequestType.title)}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{t('portal.fillRequestInfo')}</p>
              <div className="mt-6">
                <DynamicForm
                  fields={selectedRequestType.fields}
                  formData={formData}
                  onChange={handleFormChange}
                  errors={formErrors}
                />
              </div>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-border bg-card px-6 py-4">
          <div>
            {currentStep > 1 && (
              <button
                type="button"
                onClick={handleBack}
                className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <BackIcon className="h-4 w-4" />
                {t('portal.text.back')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg px-4 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {t('portal.text.cancel')}
            </button>
            {currentStep === 3 && (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={isSubmitting}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('portal.text.submitting')}
                  </>
                ) : (
                  <>
                    <Check className="h-4 w-4" />
                    {t('portal.text.submit_request')}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalEnhanced>
  );
};
