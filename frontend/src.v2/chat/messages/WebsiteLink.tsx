import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { BrandIcon } from "../../components/BrandIcon";
import { Tip, type TipSide } from "../../components/Tooltip";
import { isDesktop } from "../../desktop/runtime";
import { useI18n } from "../../i18n";
import { OpenLink } from "../../lib/website-source-icons";
import { openPreferredWebLink } from "../../lib/open-preferred-target";
import { openWebTarget } from "../openWebTarget";
import "./website-link.css";

function previewSide(target: DOMRect): TipSide {
  const below = document.documentElement.clientHeight - target.bottom;
  return below < 384 && target.top > below ? "top" : "bottom";
}

// V7Gd.N → gwXy.H → j0A9.q: without fetched page metadata the authored
// preview consists solely of the real hostname, favicon and open action.
export function WebsiteLink({ conversationId, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  conversationId?: string;
}) {
  const { t } = useI18n();
  const activate = (event: MouseEvent<HTMLAnchorElement>) => {
    props.onClick?.(event);
    if (event.defaultPrevented) return;
    if (isDesktop()) {
      event.preventDefault();
      void openPreferredWebLink(props.href, conversationId, {
        ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey,
      });
    } else if (openWebTarget(props.href)) event.preventDefault();
  };
  const content = <span className="md-website-preview-header">
    <BrandIcon value={props.href} websiteUrl={props.href} fallback="web" size={16} className="md-website-preview-icon" />
    <span className="md-website-preview-host">{new URL(props.href).hostname}</span>
    <a href={props.href} rel="noreferrer" className="md-website-preview-open"
      aria-label={t("打开网站")} onClick={activate}>
      {t("打开")}<OpenLink size={16} aria-hidden="true" />
    </a>
  </span>;
  return <Tip content={content} side={previewSide} align="start" sideOffset={4} delayDuration={700}
    interactive inline maxWidth={360} contentClassName="md-website-preview" contentLabel={props.href}>
    <a {...props} rel="noreferrer" className="md-web-link" onClick={activate}>
      <span className="md-web-link-label" data-layout="inline-flow">{props.children}</span>
    </a>
  </Tip>;
}
