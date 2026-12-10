import { BedrockRuntimeClient, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';

const novaLite = 'amazon.nova-lite-v1:0';
const ergo = 'amazon.ergo-1.0';

export function createBedrock({ modelId, region, label, endpoint, credentials }) {
  if (!modelId) return null;
  const isErgo = modelId.endsWith(ergo);
  const defaultRegion = isErgo ? 'us-east-1' : 'ap-northeast-1';
  const defaultLabel = isErgo ? 'Amazon Ergo 1.0' : modelId.endsWith(novaLite) ? 'Amazon Nova Lite' : modelId;
  const client = new BedrockRuntimeClient({ region: region || defaultRegion, endpoint, credentials, maxAttempts: 1 });
  const model = { id: modelId, label: label || defaultLabel };

  async function* streamText(messages, signal) {
    const command = new ConverseStreamCommand({
      modelId,
      messages: messages.map(({ role, content }) => ({ role, content: [{ text: content }] })),
      inferenceConfig: { maxTokens: isErgo ? 8192 : 2048 },
    });
    const { stream } = await client.send(command, { abortSignal: signal });
    let finished = false;
    for await (const event of stream) {
      const failure = event.throttlingException ?? event.modelStreamErrorException ?? event.internalServerException
        ?? event.serviceUnavailableException ?? event.validationException;
      if (failure) {
        const error = new Error(failure.message || 'Bedrock interrupted the response');
        if (event.throttlingException) error.name = 'ThrottlingException';
        throw error;
      }
      const text = event.contentBlockDelta?.delta?.text;
      if (typeof text === 'string' && text.length) yield text;
      if (event.messageStop) finished = true;
    }
    if (!finished) throw new Error('Incomplete Bedrock reply');
  }

  return { model, streamText };
}
