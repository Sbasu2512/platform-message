import { ERROR_STATUS } from '../common/api-response.js';
import { StringUtil } from '../common/utils/string.util.js';

describe('en-US.yaml', () => {
  it('has a message for every error code the API can return', () => {
    for (const code of Object.keys(ERROR_STATUS)) expect(() => StringUtil.get(code)).not.toThrow();
  });
});
