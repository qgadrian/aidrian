import { install } from './install.mjs';

// Never forward additional host arguments to the shared installer.
export default { id: 'aidrian', setup: context => install(context) };
