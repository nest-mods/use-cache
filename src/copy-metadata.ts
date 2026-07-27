export function copyMetadata(source: object, target: object): void {
  for (const metadataKey of Reflect.getMetadataKeys(source)) {
    Reflect.defineMetadata(
      metadataKey,
      Reflect.getMetadata(metadataKey, source),
      target,
    );
  }
}
