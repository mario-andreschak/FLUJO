/** Around a page that uses the whole width, such as a list with its details. */
export const WIDE_PAGE = { p: { xs: 2, md: 3, lg: 4 } };
/** On such a page the numbers stand in the middle, no wider than this. */
export const USAGE_WIDTH = 960;

const TO_READ = { mx: 'auto', px: { xs: 2, sm: 3.5 }, py: { xs: 2, sm: 2.5 } };
export const SETTINGS_PAGE = { ...TO_READ, maxWidth: 1040 };
export const HELP_PAGE = { ...TO_READ, maxWidth: 760 };
