// The app's own seal, for decisions only the user makes. Only the workbench should use it.
import { sealed } from './seal.mjs';

export function appSigner(root) {
  return (id, kind, value) => sealed(root, id, kind, value, 'app');
}
