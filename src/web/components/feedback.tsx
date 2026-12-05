import { MessageSquare } from "lucide-react";
import { BRAND } from "../../core/brand";

export function FeedbackButton() {
  return (
    <a href={BRAND.issuesUrl} target="_blank" rel="noreferrer" className="fc-btn ghost sm fc-feedback-trigger" aria-label="Report a problem">
      <MessageSquare className="fc-i sm" aria-hidden />
      <span className="lbl">Report a problem</span>
    </a>
  );
}
