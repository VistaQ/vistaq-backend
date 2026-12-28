import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { StorageServiceError } from '@src/models/errors/storage.error';
import EnvVars from '@src/utils/env';

const DELETE_LIMIT = 1000;

const client = new S3Client({});

export interface IPresignedUploadParams {
  key: string;
  contentType: string;
  maxBytes: number;
  expiresInSeconds: number;
}

export interface IPresignedUpload {
  url: string;
  fields: Record<string, string>;
}

/******************************************************************************
                            StorageService
******************************************************************************/

/** The reports bucket (`REPORTS_BUCKET`); keys are paths inside it. */
class StorageService {
  async presignedUpload(
    params: IPresignedUploadParams,
  ): Promise<IPresignedUpload> {
    try {
      return await createPresignedPost(client, {
        Bucket: EnvVars.ReportsBucket,
        Key: params.key,
        Fields: { 'Content-Type': params.contentType },
        Conditions: [['content-length-range', 1, params.maxBytes]],
        Expires: params.expiresInSeconds,
      });
    } catch (error) {
      throw new StorageServiceError(
        'StorageService.presignedUpload failed',
        error,
      );
    }
  }

  /** Returns the object's size in bytes, or null when there is no object. */
  async headSize(key: string): Promise<number | null> {
    try {
      if (!key) return null;
      const result = await client.send(
        new HeadObjectCommand({ Bucket: EnvVars.ReportsBucket, Key: key }),
      );
      return result.ContentLength ?? 0;
    } catch (error) {
      // S3 says 404 for a missing key only given s3:ListBucket, else 403.
      if (error instanceof NotFound) return null;
      throw new StorageServiceError('StorageService.headSize failed', error);
    }
  }

  async signedDownloadUrl(
    key: string,
    expiresInSeconds: number,
  ): Promise<string> {
    try {
      return await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: EnvVars.ReportsBucket, Key: key }),
        { expiresIn: expiresInSeconds },
      );
    } catch (error) {
      throw new StorageServiceError(
        'StorageService.signedDownloadUrl failed',
        error,
      );
    }
  }

  async remove(keys: string[]): Promise<void> {
    try {
      for (let i = 0; i < keys.length; i += DELETE_LIMIT) {
        const result = await client.send(
          new DeleteObjectsCommand({
            Bucket: EnvVars.ReportsBucket,
            Delete: {
              Objects: keys.slice(i, i + DELETE_LIMIT).map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
        );
        if (result.Errors?.length) {
          throw new Error(`${result.Errors.length} objects were not deleted`);
        }
      }
    } catch (error) {
      throw new StorageServiceError('StorageService.remove failed', error);
    }
  }
}

export const storageService = new StorageService();
export default storageService;
