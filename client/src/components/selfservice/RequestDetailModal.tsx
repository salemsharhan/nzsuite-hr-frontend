import { useTranslation } from 'react-i18next';
import { ModalEnhanced } from '../common/ModalEnhanced';
import { Request } from '../../services/selfServiceApi';
import { EmployeeRequestSteps, EmployeeStatusBadge } from '../approvals/EmployeeRequestProgress';
import { REQUEST_CATEGORIES } from '../../config/selfServiceRequests';
import { makeTx } from '../../utils/portalText';
import { extractAttachments } from '../../services/requestAttachments';
import { Clock, MessageSquare, Paperclip, Download, FileText } from 'lucide-react';

interface RequestDetailModalProps {
  request: Request;
  isOpen: boolean;
  onClose: () => void;
}

const formatSize = (bytes: number) => {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

// Finds the configured label for a stored form key, so the details show the same names as the form.
const findFieldLabel = (requestTitle: string, key: string): string | undefined => {
  for (const category of REQUEST_CATEGORIES) {
    for (const requestType of category.requestTypes) {
      if (requestType.title !== requestTitle) continue;
      const field = requestType.fields.find(f => f.key === key);
      if (field) return field.label;
    }
  }
  return undefined;
};

export const RequestDetailModal = ({ request, isOpen, onClose }: RequestDetailModalProps) => {
  const { t } = useTranslation();
  const tx = makeTx(t);

  const attachments = request.attachments?.length
    ? request.attachments
    : extractAttachments(request.formData);

  // Form values, skipping attachment lists (shown separately below)
  const detailEntries = Object.entries(request.formData || {}).filter(([, value]) => {
    if (value === null || value === undefined || value === '') return false;
    if (Array.isArray(value) && value.some(v => v && typeof v === 'object' && 'url' in v)) return false;
    return true;
  });

  const renderValue = (value: unknown) => {
    if (typeof value === 'boolean') return value ? t('portal.text.yes') : t('portal.text.no');
    if (Array.isArray(value)) return value.map(v => String(v)).join(', ');
    return String(value);
  };

  return (
    <ModalEnhanced isOpen={isOpen} onClose={onClose} size="lg" title={t('portal.text.request_details')}>
      <div className="space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-xl font-semibold text-foreground">{tx(request.type)}</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {request.id} • {tx(request.category)}
            </p>
          </div>
          <EmployeeStatusBadge status={request.status} currentApprover={request.currentApprover} category={request.category} />
        </div>

        {/* Progress */}
        <div className="rounded-xl border border-border p-4">
          <EmployeeRequestSteps status={request.status} currentApprover={request.currentApprover} category={request.category} />
        </div>

        {/* Submitted details */}
        {detailEntries.length > 0 && (
          <section>
            <h4 className="mb-3 text-sm font-semibold text-foreground">{t('portal.text.request_details')}</h4>
            <dl className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-muted/30">
              {detailEntries.map(([key, value]) => {
                const label = findFieldLabel(request.type, key);
                return (
                  <div key={key} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
                    <dt className="text-sm text-muted-foreground">{label ? tx(label) : key}</dt>
                    <dd className="max-w-[60%] break-words text-end text-sm font-medium text-foreground">
                      {renderValue(value)}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        )}

        {/* Attachments */}
        {attachments.length > 0 && (
          <section>
            <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
              <Paperclip className="h-4 w-4" />
              {t('portal.text.attachments')}
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                {attachments.length}
              </span>
            </h4>
            <div className="space-y-2">
              {attachments.map(attachment => (
                <a
                  key={attachment.id}
                  href={attachment.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-primary/50 hover:bg-muted/40"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                    <FileText className="h-4 w-4 text-primary" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{attachment.name}</span>
                    {attachment.size > 0 && (
                      <span className="text-xs text-muted-foreground">{formatSize(attachment.size)}</span>
                    )}
                  </span>
                  <Download className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                </a>
              ))}
            </div>
          </section>
        )}

        {/* Timeline */}
        {request.timeline.length > 0 && (
          <section>
            <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
              <Clock className="h-4 w-4" />
              {t('portal.text.timeline')}
            </h4>
            <ol className="space-y-0">
              {request.timeline.map((event, index) => {
                const isLast = index === request.timeline.length - 1;
                return (
                  <li key={event.id} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <span className={`mt-1.5 h-2.5 w-2.5 rounded-full ${isLast ? 'bg-primary' : 'bg-muted-foreground/50'}`} />
                      {!isLast && <span className="mt-1 w-px flex-1 bg-border" />}
                    </div>
                    <div className="flex-1 pb-5">
                      <p className="text-sm font-medium text-foreground">{event.action}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {event.actor} • {event.timestamp}
                      </p>
                      {event.notes && <p className="mt-1 text-sm text-muted-foreground">{event.notes}</p>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        {/* Comments */}
        {request.comments.length > 0 && (
          <section>
            <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
              <MessageSquare className="h-4 w-4" />
              {t('portal.text.comments')}
            </h4>
            <div className="space-y-3">
              {request.comments.map(comment => (
                <div key={comment.id} className="rounded-xl bg-muted/40 p-3.5">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{comment.author}</span>
                    <span className="text-xs text-muted-foreground">{comment.timestamp}</span>
                  </div>
                  <p className="text-sm text-foreground">{comment.text}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </ModalEnhanced>
  );
};
