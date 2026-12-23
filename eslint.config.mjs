import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'private_vault/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
