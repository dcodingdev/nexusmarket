import { asyncHandler, HttpError, createInternalServiceHeaders } from '@repo/common';
import { Request, Response } from 'express';
import { conversationService } from './conversation.service';
import {
    createConversationSchema,
    conversationIdParamsSchema,
} from '@repo/api-contracts';
import { getAuthenticatedUser } from '@/utils/auth';

const getAuthServiceUrl = () => {
    const raw = (process.env.AUTH_SERVICE_URL || 'http://auth-service:4001').trim().replace(/\/+$/, '');
    return raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
};

const resolveSupportAgentId = async (): Promise<string> => {
    const configuredId = process.env.SUPPORT_ADMIN_ID?.trim();
    if (configuredId) return configuredId;

    const response = await fetch(`${getAuthServiceUrl()}/api/users/internal/support-agent`, {
        headers: createInternalServiceHeaders('chat-service'),
        signal: AbortSignal.timeout(10000),
    });

    if (response.status === 404) {
        throw new HttpError(404, 'Support agent is currently offline.');
    }
    if (!response.ok) {
        throw new HttpError(502, 'Unable to reach support directory.');
    }

    const data: any = await response.json();
    if (!data?.id) {
        throw new HttpError(404, 'Support agent is currently offline.');
    }
    return String(data.id);
};

const getValidatedId = (params: unknown): string => {
    const { id } = conversationIdParamsSchema.parse(params);
    return id;
};

export const createConversationHandler = asyncHandler(async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const payload = createConversationSchema.parse(req.body);

    let participantIds = [...payload.participantIds];

    // Resolve "admin" or "support" placeholder to the actual admin user ID via auth-service
    const hasSupportPlaceholder = participantIds.some(id => id === "admin" || id === "support");
    if (hasSupportPlaceholder) {
        const supportAdminId = await resolveSupportAgentId();
        participantIds = participantIds.map(id =>
            (id === "admin" || id === "support") ? supportAdminId : id
        );
    }

    const uniqueParticipantIds = Array.from(new Set([...participantIds, user._id]));

    if (uniqueParticipantIds.length < 2) {
        throw new HttpError(400, 'Conversation must at least include one other participant');
    }

    const conversation = await conversationService.createConversation({
        title: payload.title,
        participantIds: uniqueParticipantIds,
    });

    res.status(201).json({ data: conversation });
});

export const listConversationHandler = asyncHandler(async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const { page, limit } = req.query;

    const result = await conversationService.listConversation({
        participantId: user._id,
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined
    });

    res.status(200).json({ success: true, ...result });
});

export const getConversationHandler = asyncHandler(async (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const conversationId = getValidatedId(req.params);

    const conversation = await conversationService.getConversationById(conversationId);

    if (!conversation.participantIds.includes(user._id)) {
        throw new HttpError(403, 'Unauthorized');
    }

    res.status(200).json({ data: conversation });
});
