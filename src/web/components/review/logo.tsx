import lockup from "../../../../public/brand/lockup.svg";
import lockupLight from "../../../../public/brand/lockup-light.svg";

import { BRAND } from "../../../core/brand";

/** The Framalade lockup, linking to the site: what a guest's header starts with instead of a back arrow. */
export function Logo() {
  return (
    <a href={BRAND.repoUrl} className="fc-logo" aria-label={BRAND.name} target="_blank" rel="noreferrer">
      <img className="on-dark" src={lockup} alt="" />
      <img className="on-light" src={lockupLight} alt="" />
    </a>
  );
}
