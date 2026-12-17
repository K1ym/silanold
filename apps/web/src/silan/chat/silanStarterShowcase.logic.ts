/**
 * The starter only appears on a truly fresh workspace: the conversation list has loaded and is
 * empty. It never writes anything by itself; every action waits for a click.
 */
export function shouldShowSilanStarterShowcase(input: {
  readonly newTopicStage: boolean;
  readonly ready: boolean;
  readonly conversationsLoaded: boolean;
  readonly conversationCount: number;
}): boolean {
  return (
    input.newTopicStage && input.ready && input.conversationsLoaded && input.conversationCount === 0
  );
}

/** The sample space is offered only while there is no space yet, so it cannot pile up. */
export function shouldOfferSilanSampleSpace(input: {
  readonly canMutateSpace: boolean;
  readonly spacesSupported: boolean;
  readonly spaceCount: number;
}): boolean {
  return input.canMutateSpace && input.spacesSupported && input.spaceCount === 0;
}
