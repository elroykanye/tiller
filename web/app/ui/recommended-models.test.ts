import {describe, expect, it} from 'vitest';
import {recommendedModels} from './recommended-models';

describe('recommended Go models', () => {
  it('finds preferred models by alias without confusing GLM Flash for GLM', () => {
    const models = [{provider:'OpenCode-Go', id:'vendor/DeepSeek_V4.1_Flash'},
      {provider:'OpenCode-Go', id:'glm-5.3-flash'}, {provider:'OpenCode-Go', id:'glm-5.3'}];
    expect(recommendedModels(models)).toEqual({build:models[0],review:models[2],fallback:false});
  });
  it('uses the connected Go model and discloses the fallback when only one is present', () => {
    const one = {provider:'opencode-go', id:'glm-5.3'};
    expect(recommendedModels([one])).toEqual({build:one,review:one,fallback:true});
  });
  it('never silently substitutes a different provider', () => {
    expect(recommendedModels([{provider:'openai-codex',id:'deepseek-v4.1-flash'}])).toBeNull();
  });
});
