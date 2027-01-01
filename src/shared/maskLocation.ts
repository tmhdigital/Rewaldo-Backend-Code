/** Hides the phone location (`lat` / `lng`) in a URL before it is logged. */
export const maskLocation = (url: string) =>
  url.replace(/([?&](?:lat|lng)=)[^&]*/gi, "$1***");
