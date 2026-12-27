import unittest

def connect():
    raise RuntimeError("db down")

class A(unittest.TestCase):
    def setUp(self):
        connect()

    def test_a(self):
        self.assertEqual(1, 2)

class B(unittest.TestCase):
    def test_b(self):
        self.assertEqual(1, 2)
