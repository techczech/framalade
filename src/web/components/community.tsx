import { ArrowUpRight } from "lucide-react";
import { BRAND } from "../../core/brand";

export function MadeBy() {
  return (
    <span className="fc-made-by">
      {BRAND.name} is a fork of{" "}
      <a href={BRAND.upstream.url} target="_blank" rel="noreferrer">{BRAND.upstream.name}</a>
      {" "}by {BRAND.upstream.author}.
    </span>
  );
}

export function CommunityCard() {
  return (
    <section className="fc-card fc-community" aria-labelledby="community-title" data-testid="community-card">
      <div className="part">
        <h2 id="community-title" className="fc-h3">{BRAND.name} on GitHub</h2>
        <a href={BRAND.repoUrl} target="_blank" rel="noreferrer" className="fc-btn primary sm">
          View the repository
          <ArrowUpRight className="fc-i xs" aria-hidden />
        </a>
      </div>
    </section>
  );
}
