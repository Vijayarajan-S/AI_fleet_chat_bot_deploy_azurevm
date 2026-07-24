-- Migration 011: Remove legacy auth artifacts
-- Run against identity_db after older deployments.

USE identity_db;

DROP TABLE IF EXISTS invites;