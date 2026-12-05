export const BRAND = {
  name: "Framalade",
  cli: "framalade",
  repoUrl: "https://github.com/techczech/framalade",
  issuesUrl: "https://github.com/techczech/framalade/issues",
  upstream: { name: "FrameJam", author: "Moritz Kremb", url: "https://github.com/moritzkremb/framejam" },
  cloud: false,
} as const;

export const DOCS_URL = BRAND.repoUrl + "#readme";
export const CLOUD_UNAVAILABLE = "Not available in Framalade (FrameJam Cloud is the original author's hosted service).";
