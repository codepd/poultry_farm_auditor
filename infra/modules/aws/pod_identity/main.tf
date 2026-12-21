resource "aws_eks_addon" "pod_identity_agent" {
  cluster_name                = var.cluster_name
  addon_name                  = "eks-pod-identity-agent"
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"

  tags = var.tags
}

data "aws_iam_policy_document" "pod_identity_assume" {
  statement {
    effect = "Allow"
    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }
    actions = [
      "sts:AssumeRole",
      "sts:TagSession"
    ]
  }
}

resource "aws_iam_role" "this" {
  for_each = var.pod_identities

  name               = "${var.cluster_name}-${each.key}-s3-role"
  assume_role_policy = data.aws_iam_policy_document.pod_identity_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "documents_rw" {
  for_each = var.pod_identities

  statement {
    sid    = "AllowDocumentsBucketList"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "s3:ListBucketVersions"
    ]
    resources = [
      each.value.bucket_arn
    ]
  }

  statement {
    sid    = "AllowDocumentsObjectRW"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:PutObject",
      "s3:PutObjectTagging",
      "s3:GetObjectTagging",
      "s3:DeleteObject"
    ]
    resources = [
      "${each.value.bucket_arn}/*"
    ]
  }

  statement {
    sid    = "AllowTextractAnalyzeFeedSheets"
    effect = "Allow"
    actions = [
      "textract:AnalyzeDocument"
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "documents_rw" {
  for_each = var.pod_identities

  name   = "${each.key}-s3-documents-rw"
  role   = aws_iam_role.this[each.key].name
  policy = data.aws_iam_policy_document.documents_rw[each.key].json
}

resource "aws_eks_pod_identity_association" "this" {
  for_each = var.pod_identities

  cluster_name    = var.cluster_name
  namespace       = each.value.namespace
  service_account = each.value.service_account
  role_arn        = aws_iam_role.this[each.key].arn

  depends_on = [aws_eks_addon.pod_identity_agent]
}
