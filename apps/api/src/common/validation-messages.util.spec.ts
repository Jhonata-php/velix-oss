/** Self-check: npx ts-node src/common/validation-messages.util.spec.ts */
import assert from 'node:assert';
import { translateConstraint, flattenValidationErrors } from './validation-messages.util';

assert.equal(
  translateConstraint('minLength', 'password must be longer than or equal to 6 characters', 'password'),
  'Senha precisa ter pelo menos 6 caracteres.',
);
assert.equal(translateConstraint('isEmail', 'email must be an email', 'email'), 'E-mail precisa ser um e-mail válido.');
assert.equal(translateConstraint('max', 'snapshotIntervalSec must not be greater than 86400', 'snapshotIntervalSec'), 'Intervalo pode ser no máximo 86400.');
assert.equal(translateConstraint('isIn', 'role must be one of the following values: admin, operator', 'role'), 'Perfil precisa ser um destes valores: admin, operator.');
assert.equal(translateConstraint('whitelistValidation', 'property foo should not exist', 'foo'), 'O campo "foo" não é aceito aqui.');
// mensagem própria em português passa intacta
assert.equal(translateConstraint('matches', 'Use só letras minúsculas e hífen', 'slug'), 'Use só letras minúsculas e hífen');
assert.deepEqual(
  flattenValidationErrors([
    { property: 'email', constraints: { isEmail: 'email must be an email', isNotEmpty: 'email should not be empty' }, children: [] } as any,
  ]),
  ['E-mail precisa ser um e-mail válido.', 'E-mail é obrigatório.'],
);
console.log('validation-messages.util self-check OK');
