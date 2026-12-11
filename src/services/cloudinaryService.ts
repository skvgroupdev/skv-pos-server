import "../config/env";
import { v2 as cloudinary, UploadApiResponse } from "cloudinary";
import { v4 as uuidv4 } from "uuid";

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
});

interface UploadOptions {
    folder?: string;
    namePrefix?: string;
}

export interface ImageSizeUrls {
    small: string;
    medium: string;
    original: string;
}

export interface ProductImageRefs {
    images?: string[];
    imageVariants?: ImageSizeUrls[];
}

const cleanNameForKey = (name: string) => {
    return name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9຀-໿]+/gi, "-")
        .replace(/^-+|-+$/g, "") || "tenant";
};

const buildPublicId = (namePrefix?: string) => {
    const safePrefix = namePrefix ? cleanNameForKey(namePrefix) : "";
    return `${safePrefix ? `${safePrefix}-` : ""}${uuidv4()}`;
};

const uploadBufferToCloudinary = (
    buffer: Buffer,
    options: { folder: string; publicId: string; eager?: Array<{ width: number }> }
): Promise<UploadApiResponse> => {
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            {
                folder: options.folder,
                public_id: options.publicId,
                resource_type: "image",
                eager: options.eager?.map((t) => ({
                    width: t.width,
                    crop: "limit",
                    fetch_format: "auto",
                    quality: "auto",
                })),
            },
            (error, result) => {
                if (error || !result) {
                    reject(error || new Error("Cloudinary upload failed"));
                    return;
                }
                resolve(result);
            }
        );
        stream.end(buffer);
    });
};

export const uploadToCloudinary = async (
    file: Express.Multer.File,
    options: UploadOptions = {}
): Promise<string> => {
    const folder = options.folder || "skv-pos/general";
    const result = await uploadBufferToCloudinary(file.buffer, {
        folder,
        publicId: buildPublicId(options.namePrefix),
    });
    return result.secure_url;
};

export const uploadProductImageSetToCloudinary = async (
    file: Express.Multer.File,
    options: UploadOptions = {}
): Promise<ImageSizeUrls> => {
    const smallWidth = Number(process.env.PRODUCT_IMAGE_SMALL_WIDTH || 320);
    const mediumWidth = Number(process.env.PRODUCT_IMAGE_MEDIUM_WIDTH || 800);
    const folder = options.folder || "skv-pos/products";

    const result = await uploadBufferToCloudinary(file.buffer, {
        folder,
        publicId: buildPublicId(options.namePrefix),
        eager: [{ width: smallWidth }, { width: mediumWidth }],
    });

    const [small, medium] = result.eager ?? [];
    if (!small?.secure_url || !medium?.secure_url) {
        throw new Error("Cloudinary did not return the expected image variants");
    }

    return { small: small.secure_url, medium: medium.secure_url, original: result.secure_url };
};

// Cloudinary derived (eager) images share the same public_id as the original
// asset, just with a transformation prefix before the "/v<version>/" segment —
// so every URL for one upload (small/medium/original) resolves to one id here,
// and destroying it removes the original plus its derived variants together.
const getPublicIdFromCloudinaryUrl = (url: string): string | null => {
    const match = url.match(/\/v\d+\/([^?]+)$/);
    if (!match) return null;
    return decodeURIComponent(match[1]).replace(/\.[a-z0-9]+$/i, "");
};

const collectProductImageUrls = (product: ProductImageRefs) => {
    const urls = new Set<string>();

    product.images?.forEach((url) => {
        if (url) urls.add(url);
    });

    product.imageVariants?.forEach((variant) => {
        if (variant.small) urls.add(variant.small);
        if (variant.medium) urls.add(variant.medium);
        if (variant.original) urls.add(variant.original);
    });

    return urls;
};

export const deleteCloudinaryAssetsByUrls = async (urls: Iterable<string>) => {
    const publicIds = [
        ...new Set(
            [...urls]
                .filter(Boolean)
                .map(getPublicIdFromCloudinaryUrl)
                .filter((id): id is string => Boolean(id))
        ),
    ];

    await Promise.all(
        publicIds.map((publicId) =>
            cloudinary.uploader.destroy(publicId, { invalidate: true })
        )
    );
};

export const deleteProductImagesFromCloudinary = async (
    product: ProductImageRefs,
    urlsToKeep: Iterable<string> = []
) => {
    const keepUrls = new Set(urlsToKeep);
    const urlsToDelete = [...collectProductImageUrls(product)].filter((url) => {
        return !keepUrls.has(url);
    });

    if (urlsToDelete.length === 0) return;

    await deleteCloudinaryAssetsByUrls(urlsToDelete);
};
