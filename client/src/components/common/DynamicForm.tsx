import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { cn } from './UIComponents';
import { Upload, X, FileText } from 'lucide-react';
import { makeTx } from '../../utils/portalText';

export interface FieldConfig {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date' | 'time' | 'number' | 'checkbox' | 'file';
  required?: boolean;
  conditionalRequired?: (formData: Record<string, any>) => boolean;
  options?: { label: string; value: string }[];
  placeholder?: string;
  validation?: {
    min?: number;
    max?: number;
    pattern?: RegExp;
    message?: string;
  };
  fileConfig?: {
    allowedTypes?: string[];
    maxSize?: number; // in MB
    multiple?: boolean;
  };
  dependsOn?: {
    field: string;
    value: any;
  };
}

interface DynamicFormProps {
  fields: FieldConfig[];
  formData: Record<string, any>;
  onChange: (key: string, value: any) => void;
  errors?: Record<string, string>;
  className?: string;
}

const inputClasses = (hasError: boolean) =>
  cn(
    'w-full h-11 px-3.5 rounded-xl border bg-background text-sm text-foreground',
    'placeholder:text-muted-foreground transition-colors',
    'focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary',
    hasError ? 'border-red-500' : 'border-border'
  );

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const DynamicForm = ({ fields, formData, onChange, errors = {}, className }: DynamicFormProps) => {
  const { t } = useTranslation();
  const tx = makeTx(t);
  const [dragKey, setDragKey] = useState<string | null>(null);

  const isFieldVisible = (field: FieldConfig): boolean => {
    if (!field.dependsOn) return true;
    return formData[field.dependsOn.field] === field.dependsOn.value;
  };

  const isFieldRequired = (field: FieldConfig): boolean => {
    if (field.conditionalRequired) return field.conditionalRequired(formData);
    return field.required || false;
  };

  // Adds files to a file field. Multi-file fields append; single-file fields replace.
  const addFiles = (field: FieldConfig, incoming: File[]) => {
    const config = field.fileConfig;
    const current: File[] = Array.isArray(formData[field.key]) ? formData[field.key] : [];
    const accepted: File[] = [];

    for (const file of incoming) {
      if (config?.allowedTypes?.length) {
        const ext = '.' + (file.name.split('.').pop() || '').toLowerCase();
        if (!config.allowedTypes.includes(ext)) {
          toast.error(t('portal.invalidFileType', { name: file.name }));
          continue;
        }
      }
      if (config?.maxSize && file.size / (1024 * 1024) > config.maxSize) {
        toast.error(t('portal.fileTooLarge', { name: file.name, max: config.maxSize }));
        continue;
      }
      accepted.push(file);
    }

    if (accepted.length === 0) return;

    if (!config?.multiple) {
      onChange(field.key, [accepted[0]]);
      return;
    }

    // Skip duplicates (same name and size) so re-picking a file does not add it twice.
    const merged = [...current];
    for (const file of accepted) {
      const duplicate = merged.some(f => f.name === file.name && f.size === file.size);
      if (!duplicate) merged.push(file);
    }
    onChange(field.key, merged);
  };

  const removeFile = (field: FieldConfig, index: number) => {
    const current: File[] = Array.isArray(formData[field.key]) ? formData[field.key] : [];
    const next = current.filter((_, i) => i !== index);
    onChange(field.key, next.length > 0 ? next : null);
  };

  const renderFileField = (field: FieldConfig) => {
    const files: File[] = Array.isArray(formData[field.key]) ? formData[field.key] : [];
    const hasError = Boolean(errors[field.key]);
    const isDragging = dragKey === field.key;
    const allowed = field.fileConfig?.allowedTypes?.join(', ');

    return (
      <div className="space-y-3">
        <label
          onDragOver={(e) => { e.preventDefault(); setDragKey(field.key); }}
          onDragLeave={() => setDragKey(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDragKey(null);
            addFiles(field, Array.from(e.dataTransfer.files));
          }}
          className={cn(
            'flex flex-col items-center justify-center gap-2 w-full px-4 py-7 rounded-xl border-2 border-dashed',
            'text-center cursor-pointer transition-colors',
            isDragging
              ? 'border-primary bg-primary/5'
              : hasError
                ? 'border-red-500 bg-red-500/5'
                : 'border-border hover:border-primary/50 hover:bg-muted/40'
          )}
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10">
            <Upload className="w-5 h-5 text-primary" />
          </span>
          <p className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{t('portal.text.click_to_upload')}</span>{' '}
            {t('portal.text.or_drag_and_drop')}
          </p>
          {(allowed || field.fileConfig?.maxSize) && (
            <p className="text-xs text-muted-foreground">
              {[allowed, field.fileConfig?.maxSize ? t('portal.maxSizeMb', { max: field.fileConfig.maxSize }) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          <input
            type="file"
            className="sr-only"
            multiple={Boolean(field.fileConfig?.multiple)}
            accept={field.fileConfig?.allowedTypes?.join(',')}
            onChange={(e) => {
              addFiles(field, Array.from(e.target.files || []));
              e.target.value = '';
            }}
          />
        </label>

        {files.length > 0 && (
          <ul className="space-y-2">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${file.size}-${index}`}
                className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background">
                  <FileText className="w-4 h-4 text-primary" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{file.name}</p>
                  <p className="text-xs text-muted-foreground">{formatSize(file.size)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(field, index)}
                  aria-label={t('portal.text.remove')}
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const renderField = (field: FieldConfig) => {
    const hasError = Boolean(errors[field.key]);
    const value = formData[field.key] ?? '';

    switch (field.type) {
      case 'text':
      case 'number':
        return (
          <input
            type={field.type}
            value={value}
            onChange={(e) => onChange(field.key, e.target.value)}
            placeholder={field.placeholder ? tx(field.placeholder) : undefined}
            className={inputClasses(hasError)}
            {...(field.validation?.min !== undefined && { min: field.validation.min })}
            {...(field.validation?.max !== undefined && { max: field.validation.max })}
          />
        );

      case 'textarea':
        return (
          <textarea
            value={value}
            onChange={(e) => onChange(field.key, e.target.value)}
            placeholder={field.placeholder ? tx(field.placeholder) : undefined}
            rows={4}
            className={cn(inputClasses(hasError), 'h-auto min-h-[112px] py-3 resize-y')}
          />
        );

      case 'select':
        return (
          <select
            value={value}
            onChange={(e) => onChange(field.key, e.target.value)}
            className={inputClasses(hasError)}
          >
            <option value="">{t('portal.text.select_option')}</option>
            {field.options?.map(option => (
              <option key={option.value} value={option.value}>
                {tx(option.label)}
              </option>
            ))}
          </select>
        );

      case 'date':
      case 'time':
        return (
          <input
            type={field.type}
            value={value}
            onChange={(e) => onChange(field.key, e.target.value)}
            className={inputClasses(hasError)}
          />
        );

      case 'checkbox':
        return (
          <label className="flex items-start gap-3 rounded-xl border border-border bg-muted/30 p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(value)}
              onChange={(e) => onChange(field.key, e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-2 focus:ring-primary/40"
            />
            <span className="text-sm text-foreground">{tx(field.placeholder || field.label)}</span>
          </label>
        );

      case 'file':
        return renderFileField(field);

      default:
        return null;
    }
  };

  return (
    <div className={cn('space-y-5', className)}>
      {fields.filter(isFieldVisible).map(field => (
        <div key={field.key} className="space-y-2">
          {field.type !== 'checkbox' && (
            <label className="flex items-center gap-1 text-sm font-medium text-foreground">
              {tx(field.label)}
              {isFieldRequired(field) && <span className="text-red-500">*</span>}
            </label>
          )}
          {renderField(field)}
          {errors[field.key] && (
            <p className="text-xs text-red-500">{errors[field.key]}</p>
          )}
        </div>
      ))}
    </div>
  );
};
