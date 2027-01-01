// Ready-made subtitle looks and the list of translation languages.
const look = (label, style, color, highlight, outlineColor = '#000000', extra = {}) =>
  ({ label, captions: { style, color, highlight, outlineColor, background: false, backgroundColor: '#000000', ...extra } });
export const TEMPLATES = {
  bold: look('Bold purple', 'bold', '#ffffff', '#a855f7'),
  yellow: look('Yellow punch', 'bold', '#ffffff', '#ffe600'),
  green: look('Money green', 'bold', '#ffffff', '#22e06b'),
  red: look('Red alert', 'bold', '#ffffff', '#ff3b30'),
  neon: look('Neon blue', 'bold', '#e8fbff', '#00e5ff', '#10206b'),
  oneword: look('One big word', 'oneword', '#ffffff', '#ffe600'),
  karaoke: look('Karaoke', 'karaoke', '#ffffff', '#38bdf8'),
  boxed: look('Black box', 'clean', '#ffffff', '#ffd166', '#000000', { background: true }),
  clean: look('Clean', 'clean', '#ffffff', '#ffffff'),
  serif: look('Classic serif', 'serif', '#fff8e7', '#f4c95d')
};
export const TEMPLATE_OPTIONS = Object.entries(TEMPLATES).map(([k, v]) => [k, v.label]);
export const LANGUAGES = ['English', 'French', 'Spanish', 'Portuguese', 'German', 'Swahili', 'Hausa', 'Yoruba', 'Igbo', 'Nigerian Pidgin'];
export const LANGUAGE_OPTIONS = [['', 'Same as the video'], ...LANGUAGES];
