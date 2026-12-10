/**
 * Where each platform's own interface covers a vertical (9:16) video, for the Phone view's overlay.
 * Rectangles are percentages of the frame: x, y, w, h (0-100). Edit the numbers here to correct them; nothing else
 * reads them.
 *
 * PROVISIONAL, NOT OFFICIAL. Neither YouTube nor LinkedIn publishes exact pixel values for organic video. These are
 * estimates drawn from third-party guides that disagree with each other (searched 10 Dec 2026):
 *  - Shared "universal" safe zone of 900x1400 px centred in 1080x1920 (about 8% either side, 13% top, 14% bottom):
 *    https://adaptlypost.com/blog/social-media-safe-zones-2026-complete-guide and https://reap.video/blog/short-form-video-safe-zones
 *  - LinkedIn vertical video, central zone 1010x1720 px, top 100 px (profile) and bottom 100 px (engagement) at risk:
 *    https://www.kapwing.com/video-editor/linkedin/safe-zone
 *  - Shorts button column on the right and title/channel at bottom left: https://www.kapwing.com/video-editor/youtube-shorts/safe-zone
 * The Shorts right column and the LinkedIn caption height are my own rounding of those. Check them against the
 * platform's own preview and correct.
 */
export interface SafeRect {
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlatformOverlay {
  id: string;
  name: string;
  rects: SafeRect[];
}

export const PLATFORM_OVERLAYS: PlatformOverlay[] = [
  {
    id: "shorts",
    name: "YouTube Shorts",
    rects: [
      { label: "Top bar", x: 0, y: 0, w: 100, h: 12 },
      { label: "Buttons", x: 84, y: 48, w: 16, h: 36 },
      { label: "Title and channel", x: 0, y: 82, w: 84, h: 18 },
    ],
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    rects: [
      { label: "Profile bar", x: 0, y: 0, w: 100, h: 6 },
      { label: "Caption and actions", x: 0, y: 80, w: 100, h: 20 },
    ],
  },
];
